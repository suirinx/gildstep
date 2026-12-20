// End-to-End Tests for Unified Bi-Directional Agent Runtime & MCP v2:
// - RuntimeTelemetryHub (ring buffer cap 200, pub/sub, aggressive privacy sanitization)
// - AgentUndoJournal (VACUUM INTO snapshot, FIFO cap 15, verifyCandidateDatabase, atomic WriteGate rollback)
// - UiControlBridge (sanitized UI snapshot, allowlisted commands, takeover state, lock reset)
// - MCP v2 (64 tools, capabilities.resources, resources/list & resources/read, Loopback SSE auth & instant lock/killSwitch teardown,
//   batch_repair_ledger dryRun + commit + undo_last_agent_action + event:ledgerMutated, Tier-3 approval enforcement, stdioBridge 95s timeout)

import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteEngine, WriteGate } from '../../src/main/db/engine'
import { ensureStorageDirectories, resolveStoragePaths } from '../../src/main/db/profiles'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import {
  ReconciliationRepository,
  createRepositories,
  type DomainRepositories
} from '../../src/main/db/repositories'
import { SecurityGuard } from '../../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import {
  RUNTIME_TELEMETRY_MAX_EVENTS,
  RuntimeTelemetryHub,
  sanitizeTelemetryText
} from '../../src/main/services/agent/runtimeTelemetryHub'
import {
  AGENT_UNDO_MAX_SNAPSHOTS,
  AgentUndoJournal
} from '../../src/main/services/agent/agentUndoJournal'
import { UiControlBridge } from '../../src/main/services/agent/uiControlBridge'
import {
  executeSafeRepairBatch,
  validateSafeRepairOp
} from '../../src/main/services/agent/agentRuntimeHelpers'
import { registerAgentRuntimeIpcHandlers } from '../../src/main/ipc/registerAgentRuntimeIpc'
import {
  auditLedgerContradictions,
  redactAuditReportForPrivacy
} from '../../src/shared/engine/ledgerContradictionAuditor'
import { IPC_CHANNELS } from '../../src/shared/types/ipc'
import { createGuardWriteGateBridge, type IpcRegisterFn } from '../../src/main/ipc/registerIpc'
import {
  MCP_BROKER_TRADE_TOOLS,
  MCP_DESTRUCTIVE_TOOLS,
  MCP_READ_ONLY_TOOLS,
  MCP_RESOURCES,
  MCP_SUPPORTED_TOOLS,
  MCP_WRITE_TOOLS,
  McpService
} from '../../src/main/services/mcp/mcpService'
import {
  DEFAULT_STDIO_BRIDGE_TIMEOUT_MS,
  readStdioBridgeConfig,
  resolveStdioBridgeTimeoutMs
} from '../../src/main/services/mcp/stdioBridge'
import { PRICE_SCALE, QTY_SCALE } from '../../src/shared/engine/money'
import type { BrokerLiveHubServiceLike } from '../../src/main/services/mcp/mcpService'
import type { LedgerMutatedEvent, McpPendingApprovalRecord, ProfileId } from '../../src/shared/types/domain'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []
const activeMcps: McpService[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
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

function httpPostRaw(opts: {
  port: number
  headers: Record<string, string>
  body: string
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: opts.port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(opts.body, 'utf8'),
          ...opts.headers
        }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        )
      }
    )
    req.on('error', reject)
    req.write(opts.body)
    req.end()
  })
}

function httpGetRaw(opts: {
  port: number
  path: string
  headers: Record<string, string>
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: opts.port,
        path: opts.path,
        method: 'GET',
        headers: opts.headers
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        )
      }
    )
    req.on('error', reject)
    req.end()
  })
}

async function createRuntimeHarness(options?: { privacyBlur?: boolean }) {
  const dir = makeTempDir('gildstep-mcp-v2-')
  const paths = resolveStoragePaths(dir)
  ensureStorageDirectories(paths)

  let activeProfile: ProfileId = 'real'
  let engine = new SqliteEngine(paths.realDbPath)
  openEngines.push(engine)
  initializeFreshDatabase(engine, { profile: activeProfile, baseCurrency: 'CNY' })

  const now = new Date('2026-12-15T10:00:00.000Z')
  const writeGate = new WriteGate()
  const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.securityDir))
  const guard = new SecurityGuard({
    lockStore,
    getTrustedMainFrame: () => null,
    isPackaged: false
  })
  if (options?.privacyBlur) {
    guard.setPrivacyBlur(true)
  }

  let repos: DomainRepositories = createRepositories(engine, {
    nowProvider: () => now,
    writeGate
  })
  let reconciliation = new ReconciliationRepository(engine, { writeGate })

  const telemetryHub = new RuntimeTelemetryHub({ nowProvider: () => now })
  const uiBridge = new UiControlBridge({ nowProvider: () => now })
  const mutatedEvents: LedgerMutatedEvent[] = []
  uiBridge.onLedgerMutated((ev) => mutatedEvents.push(ev))

  const undoJournal = new AgentUndoJournal({
    storagePaths: paths,
    getActiveProfile: () => activeProfile,
    getCurrentEngine: () => engine,
    getCurrentDbHealth: () => 'healthy',
    writeGate,
    isPrivacyBlurred: () => guard.isPrivacyBlurred(),
    nowProvider: () => now,
    onRestored: ({ engine: restoredEngine, entry }) => {
      engine = restoredEngine
      openEngines.push(restoredEngine)
      repos = createRepositories(engine, { nowProvider: () => now, writeGate })
      reconciliation = new ReconciliationRepository(engine, { writeGate })
      const ledgerGeneration = guard.bumpLedgerGeneration()
      uiBridge.completeTask({
        lastUndoEntryId: entry.entryId,
        lastUndoSummaryZh: entry.summaryZh,
        lastUndoSummaryEn: entry.summaryEn
      })
      uiBridge.notifyLedgerMutated({
        reason: 'agent_undo_restore',
        source: 'undo',
        ledgerGeneration,
        undoEntryId: entry.entryId
      })
      return { ledgerGeneration }
    }
  })

  // Seed realistic ledger data including Privacy Canary 8362517
  const group = repos.portfolio.listGroups()[0]
  const account = repos.portfolio.upsertAccount({
    name: 'Canary Broker 8362517',
    institution: 'LocalBroker',
    accountType: 'broker',
    defaultCurrency: 'CNY',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: group.id
  })
  const asset = repos.portfolio.upsertAsset({
    symbol: '600519',
    market: 'CN_A',
    assetClass: 'equity_cn',
    name: 'Kweichow Moutai 8362517',
    currency: 'CNY',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    includeInInvestment: true,
    accountId: account.id,
    groupId: group.id
  })
  repos.portfolio.saveFxBatch([
    {
      pair: 'USD/CNY',
      rateMicros: 7_200_000,
      quoteAt: '2026-12-15T00:00:00.000Z',
      fetchedAt: '2026-12-15T00:00:00.000Z',
      source: 'test',
      manualOverrideMicros: null
    }
  ])
  repos.portfolio.recordTrade({
    eventType: 'DEPOSIT',
    accountId: account.id,
    eventDate: '2026-01-05',
    linkCashAccount: true,
    grossAmountMinor: 8_362_517,
    currency: 'CNY',
    note: 'Seed deposit 8362517'
  })
  const buyRes = repos.portfolio.recordTrade({
    eventType: 'BUY',
    accountId: account.id,
    assetId: asset.id,
    eventDate: '2026-02-10',
    linkCashAccount: true,
    quantityScaled: 10 * QTY_SCALE,
    unitPriceScaled: 1500 * PRICE_SCALE,
    grossAmountMinor: 1_500_000,
    feeMinor: 100,
    taxMinor: 0,
    currency: 'CNY',
    note: 'Initial buy'
  })
  // Add an intentional duplicate DEPOSIT so contradiction audit finds a real issue
  const dupDep1 = repos.portfolio.recordTrade({
    eventType: 'DEPOSIT',
    accountId: account.id,
    eventDate: '2026-04-01',
    linkCashAccount: true,
    grossAmountMinor: 500_000,
    currency: 'CNY',
    note: 'Duplicate cash check'
  })
  const dupDep2 = repos.portfolio.recordTrade({
    eventType: 'DEPOSIT',
    accountId: account.id,
    eventDate: '2026-04-01',
    linkCashAccount: true,
    grossAmountMinor: 500_000,
    currency: 'CNY',
    note: 'Duplicate cash check'
  })

  const approvals: McpPendingApprovalRecord[] = []
  let quoteSourcePref = 'auto'
  const brokerApprovalCalls = vi.fn(async (intent: Record<string, unknown>) => ({
    approvalId: 'bta-plan-a-1',
    nonce: 'secret-nonce-never-exposed-to-mcp',
    digest: 'sha256-digest',
    mode: 'live' as const,
    requestedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 60_000).toISOString(),
    ttlSeconds: 60,
    intent,
    preview: { ok: true, warnings: [] },
    message: 'Pending human confirmation in Desktop modal'
  }))
  const brokerHub: BrokerLiveHubServiceLike = {
    getBrokerLiveConfig: () => ({
      betaLiveTradingOptIn: true,
      ibkr: { enabled: true, configured: true, mode: 'live', host: '127.0.0.1', port: 5000 },
      schwab: { enabled: false, configured: false, mode: 'readonly' }
    }) as never,
    getBrokerLiveSnapshot: async () => ({
      fetchedAt: now.toISOString(),
      providers: [],
      positions: [],
      cashBalances: []
    }) as never,
    getBrokerLiveQuotes: async () => [],
    getBrokerOptionChain: async () => ({ underlyingSymbol: 'AAPL', calls: [], puts: [] }) as never,
    previewBrokerOrderWhatIf: async () => ({ ok: true, warnings: [] }) as never,
    requestLiveTradeApproval: brokerApprovalCalls as never
  }

  const mcp = new McpService({
    securityDir: paths.securityDir,
    guard,
    nowProvider: () => now,
    approvalTimeoutMs: 500,
    runtimeTelemetryHub: telemetryHub,
    uiControlBridge: uiBridge,
    agentUndoJournal: undoJournal,
    onApprovalRequested: (a) => approvals.push(a),
    withAuthorizedRepos: async (fn) =>
      fn({
        portfolio: repos.portfolio,
        obligations: repos.obligations,
        reconciliation,
        settingsAlerts: repos.settingsAlerts,
        wealthPlanner: repos.wealthPlanner,
        engine,
        agentUndoJournal: undoJournal,
        uiControlBridge: uiBridge,
        runtimeTelemetryHub: telemetryHub,
        brokerLiveHubService: brokerHub,
        autoExecutionService: {
          upsertRule: (input: Record<string, unknown>) => ({
            id: 'paper-rule-1',
            ...input,
            status: 'active',
            createdAt: now.toISOString(),
            updatedAt: now.toISOString()
          })
        } as never,
        setMarketDataSourcePreference: (pref) => {
          quoteSourcePref = pref
          return pref
        },
        getUpcomingEarnings: () => [
          { symbol: '600519', companyName: 'Moutai', earningsDate: '2026-12-18', timing: 'after_close' }
        ],
        onLedgerMutated: ({ reason, affectedEventIds, undoEntryId }) => {
          const ledgerGeneration = guard.bumpLedgerGeneration()
          uiBridge.notifyLedgerMutated({
            reason,
            source: 'mcp',
            ledgerGeneration,
            undoEntryId,
            affectedEventIds
          })
        }
      })
  })
  activeMcps.push(mcp)

  return {
    dir,
    paths,
    guard,
    writeGate,
    telemetryHub,
    uiBridge,
    undoJournal,
    mcp,
    approvals,
    mutatedEvents,
    brokerApprovalCalls,
    getEngine: () => engine,
    getRepos: () => repos,
    getQuoteSourcePref: () => quoteSourcePref,
    account,
    asset,
    buyEventId: buyRes.event.id,
    dupDep1Id: dupDep1.event.id,
    dupDep2Id: dupDep2.event.id
  }
}

describe('RuntimeTelemetryHub — Privacy Sanitization, Ring Buffer & Pub/Sub', () => {
  it('enforces cap=200 FIFO ring buffer, pub/sub listeners, and strips paths, URLs, emails, tokens & >=4-digit canary numbers', () => {
    const hub = new RuntimeTelemetryHub({ nowProvider: () => new Date('2026-12-15T10:00:00.000Z') })
    const received: string[] = []
    const unsub = hub.subscribe((ev) => received.push(ev.id))

    const sensitive = hub.emit({
      kind: 'ipc_error',
      severity: 'error',
      code: 'INTERNAL_ERROR',
      source: 'ipc',
      view: 'holdings',
      symbol: 'AAPL',
      market: 'US',
      message:
        'Failed C:\\Users\\alice\\gildstep.db https://api.example.com/v1?token=abc123 user@example.com Bearer tok_secret999 amount ¥83,625.17 canary 8362517'
    })

    expect(received).toHaveLength(1)
    expect(received[0]).toBe(sensitive.id)
    const json = JSON.stringify(sensitive)
    expect(json).not.toContain('C:\\Users\\alice')
    expect(json).not.toContain('token=abc123')
    expect(json).not.toContain('user@example.com')
    expect(json).not.toContain('tok_secret999')
    expect(json).not.toContain('83,625.17')
    expect(json).not.toContain('8362517')
    expect(sanitizeTelemetryText('/Users/bob/secret/ledger.db 99999')).not.toContain('/Users/bob')
    expect(sanitizeTelemetryText('/Users/bob/secret/ledger.db 99999')).not.toContain('99999')

    unsub()

    // Push 250 more events and confirm FIFO ring buffer caps strictly at 200
    for (let i = 0; i < 250; i += 1) {
      hub.emit({
        kind: 'quote_degraded',
        severity: 'warn',
        code: `QUOTE_WARN_${i}`,
        source: 'quotes'
      })
    }
    expect(received).toHaveLength(1) // unsubscribed
    const feed = hub.getFeed({ limit: 500 })
    expect(feed.summary.totalBuffered).toBe(RUNTIME_TELEMETRY_MAX_EVENTS)
    expect(feed.events).toHaveLength(RUNTIME_TELEMETRY_MAX_EVENTS)
    expect(feed.events[0].code).toBe('QUOTE_WARN_249')
  })
})

describe('AgentUndoJournal — VACUUM INTO Snapshot, FIFO Cap 15, Integrity Verification & Atomic Rollback', () => {
  it('captures privacy-safe snapshots, prunes FIFO cap 15, rejects corrupted snapshot via verifyCandidateDatabase, and atomically rolls back SQLite state', async () => {
    const h = await createRuntimeHarness({ privacyBlur: true })

    // 1. Capture snapshot before mutation (with privacyBlur on -> canary 8362517 scrubbed from summary!)
    const beforeCount = h.getRepos().portfolio.listEvents({ limit: 100 }).length
    const entry = h.undoJournal.captureBeforeMutation({
      toolName: 'edit_ledger_event',
      actorLabel: 'MCP Agent',
      summaryZh: '修改 8362517 账本记录',
      summaryEn: 'Edit 8362517 ledger event',
      privacyBlur: true
    })
    expect(entry.privacyRedacted).toBe(true)
    expect(entry.summaryZh).not.toContain('8362517')
    expect(entry.summaryEn).not.toContain('8362517')

    const snapPath = path.join(h.undoJournal.getUndoDir('real'), entry.snapshotFileName)
    expect(fs.existsSync(snapPath)).toBe(true)

    // 2. Mutate SQLite ledger after snapshot
    h.getRepos().portfolio.recordTrade({
      eventType: 'DEPOSIT',
      accountId: h.account.id,
      eventDate: '2026-12-12',
      linkCashAccount: true,
      grossAmountMinor: 123_456,
      currency: 'CNY',
      note: 'Post-snapshot mutation'
    })
    expect(h.getRepos().portfolio.listEvents({ limit: 100 }).length).toBe(beforeCount + 1)

    // 3. Atomic undoAction restores exact pre-mutation row count and bumps ledgerGeneration
    const genBefore = h.guard.getLedgerGeneration()
    const undoRes = await h.undoJournal.undoAction(entry.entryId)
    expect(undoRes.undone).toBe(true)
    expect(undoRes.entry.undone).toBe(true)
    expect(undoRes.ledgerGeneration).toBe(genBefore + 1)
    expect(h.getRepos().portfolio.listEvents({ limit: 100 }).length).toBe(beforeCount)

    // 4. Corrupt a snapshot file and confirm verifyCandidateDatabase rejects rollback cleanly
    const corruptEntry = h.undoJournal.captureBeforeMutation({
      toolName: 'batch_repair_ledger',
      summaryZh: '测试损坏快照',
      summaryEn: 'Test corrupted snapshot'
    })
    const corruptPath = path.join(h.undoJournal.getUndoDir('real'), corruptEntry.snapshotFileName)
    fs.writeFileSync(corruptPath, 'NOT_A_VALID_SQLITE_DATABASE_HEADER', 'utf8')
    await expect(h.undoJournal.undoAction(corruptEntry.entryId)).rejects.toThrow()

    // 5. FIFO Cap 15 pruning on overflow
    for (let i = 0; i < AGENT_UNDO_MAX_SNAPSHOTS + 4; i += 1) {
      h.undoJournal.captureBeforeMutation({
        toolName: 'batch_repair_ledger',
        summaryZh: `快照 #${i}`,
        summaryEn: `Snapshot #${i}`
      })
    }
    const listed = h.undoJournal.listEntries({ limit: 50, includeUndone: true })
    expect(listed.length).toBeLessThanOrEqual(AGENT_UNDO_MAX_SNAPSHOTS)
    const dbFiles = fs
      .readdirSync(h.undoJournal.getUndoDir('real'))
      .filter((f) => f.endsWith('.db'))
    expect(dbFiles.length).toBeLessThanOrEqual(AGENT_UNDO_MAX_SNAPSHOTS)
  })
})

describe('UiControlBridge — Sanitized UI State, Allowlisted Commands & Lock Reset', () => {
  it('validates allowlisted navigation/modal commands, tracks takeover pause/resume, and resets on lock', () => {
    const bridge = new UiControlBridge({ nowProvider: () => new Date('2026-12-15T10:00:00.000Z') })
    const cmds: string[] = []
    bridge.onUiCommand((c) => cmds.push(c.action))

    const snap = bridge.reportUiState({
      activeView: 'holdings',
      activeModal: 'quick_transaction',
      selectedSymbol: 'aapl',
      viewScope: 'investment',
      displayCurrency: 'USD',
      recentToastCodes: ['QUOTE_OK']
    })
    expect(snap.activeView).toBe('holdings')
    expect(snap.activeModal).toBe('quick_transaction')
    expect(snap.selectedSymbol).toBe('AAPL')

    const navCmd = bridge.dispatchUiCommand({ action: 'navigate', view: 'rebalance' })
    expect(navCmd.view).toBe('rebalance')
    expect(cmds).toEqual(['navigate'])

    expect(() =>
      bridge.dispatchUiCommand({ action: 'navigate', view: 'evil_unlisted_view' })
    ).toThrow()

    bridge.beginTask({ actorLabel: 'MCP Agent', taskZh: '正在核查', taskEn: 'Auditing' })
    expect(bridge.getTakeoverState().active).toBe(true)
    bridge.pauseTakeover()
    expect(bridge.getTakeoverState().paused).toBe(true)
    bridge.resumeTakeover()
    expect(bridge.getTakeoverState().paused).toBe(false)

    bridge.resetOnLock()
    expect(bridge.getTakeoverState().active).toBe(false)
    expect(bridge.getUiState().selectedSymbol).toBeNull()
  })
})

describe('MCP v2 — 64 Tools, Resources, Loopback SSE, DryRun/Commit Repair, Rollback, Tier-3 Gate & 95s Stdio Timeout', () => {
  it('verifies stdioBridge default 95s timeout and GILDSTEP_MCP_TIMEOUT_MS env override', () => {
    expect(DEFAULT_STDIO_BRIDGE_TIMEOUT_MS).toBe(95_000)
    expect(resolveStdioBridgeTimeoutMs(undefined)).toBe(95_000)
    expect(resolveStdioBridgeTimeoutMs('120000')).toBe(120_000)
    expect(resolveStdioBridgeTimeoutMs('500')).toBe(95_000) // below min falls back safely
    expect(
      readStdioBridgeConfig({
        GILDSTEP_MCP_PORT: '19450',
        GILDSTEP_MCP_TOKEN: 'tok-abc'
      })
    ).toEqual({ port: 19450, token: 'tok-abc', timeoutMs: 95_000 })
    expect(
      readStdioBridgeConfig({
        GILDSTEP_MCP_PORT: '19450',
        GILDSTEP_MCP_TOKEN: 'tok-abc',
        GILDSTEP_MCP_TIMEOUT_MS: '105000'
      })
    ).toEqual({ port: 19450, token: 'tok-abc', timeoutMs: 105_000 })
  })

  it('exposes all 64 tools, capabilities.resources, 4 gildstep:// resources (privacy-redacted), and Loopback SSE with instant lock/killSwitch teardown', async () => {
    const h = await createRuntimeHarness()

    expect(MCP_READ_ONLY_TOOLS).toHaveLength(38)
    expect(MCP_WRITE_TOOLS).toHaveLength(22)
    expect(MCP_DESTRUCTIVE_TOOLS).toHaveLength(2)
    expect(MCP_BROKER_TRADE_TOOLS).toHaveLength(2)
    expect(MCP_SUPPORTED_TOOLS).toHaveLength(64)
    expect(MCP_RESOURCES).toHaveLength(4)

    await h.mcp.updateSettings({
      enabled: true,
      httpEnabled: true,
      httpPort: 0,
      accessMode: 'privacy_ratio_only'
    })
    const port = h.mcp.getBoundHttpPort()!
    const { token } = h.mcp.rotateToken()
    const authHeaders = { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token}` }

    // 1. initialize reports capabilities.resources
    const initRes = await httpPostRaw({
      port,
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })
    })
    expect(initRes.status).toBe(200)
    const initJson = JSON.parse(initRes.body) as {
      result: { capabilities: { tools: Record<string, unknown>; resources: { subscribe: boolean; listChanged: boolean } } }
    }
    expect(initJson.result.capabilities.resources).toEqual({ subscribe: true, listChanged: true })

    // 2. tools/list returns all 64 tools
    const listToolsRes = await httpPostRaw({
      port,
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    })
    expect(listToolsRes.status).toBe(200)
    const toolsJson = JSON.parse(listToolsRes.body) as { result: { tools: Array<{ name: string }> } }
    expect(toolsJson.result.tools).toHaveLength(64)

    // 3. resources/list returns all 4 gildstep:// URIs
    const listRes = await httpPostRaw({
      port,
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/list' })
    })
    expect(listRes.status).toBe(200)
    const resListJson = JSON.parse(listRes.body) as {
      result: { resources: Array<{ uri: string }> }
    }
    expect(resListJson.result.resources.map((r) => r.uri)).toEqual([
      'gildstep://runtime/health-feed',
      'gildstep://runtime/ui-state',
      'gildstep://audit/ledger-contradictions',
      'gildstep://agent/undo-journal'
    ])

    // 4. resources/read reads all 4 resources cleanly with ZERO canary 8362517 or filesystem path leaks!
    for (const r of MCP_RESOURCES) {
      const readRes = await httpPostRaw({
        port,
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `read-${r.uri}`,
          method: 'resources/read',
          params: { uri: r.uri }
        })
      })
      expect(readRes.status).toBe(200)
      expect(readRes.body).not.toContain('8362517')
      expect(readRes.body).not.toContain('Canary Broker')
      expect(readRes.body).not.toContain(h.dir)
      const parsed = JSON.parse(readRes.body) as {
        result: { contents: Array<{ uri: string; mimeType: string; text: string }> }
      }
      expect(parsed.result.contents[0].uri).toBe(r.uri)
      expect(parsed.result.contents[0].mimeType).toBe('application/json')
      expect(() => JSON.parse(parsed.result.contents[0].text)).not.toThrow()
    }

    // 5. Loopback SSE auth checks: rejects bad Bearer (401) and non-loopback Origin (403)
    const unauthSse = await httpGetRaw({
      port,
      path: '/mcp/events',
      headers: { Host: `127.0.0.1:${port}`, Authorization: 'Bearer wrong-token' }
    })
    expect(unauthSse.status).toBe(401)

    const badOriginSse = await httpGetRaw({
      port,
      path: '/mcp/events',
      headers: { ...authHeaders, Origin: 'https://evil.example.com' }
    })
    expect(badOriginSse.status).toBe(403)

    // 6. Connect authorized SSE stream, receive live events, then verify instant disconnect on lock!
    const sseChunks: string[] = []
    let sseClosed = false
    const sseEndedPromise = new Promise<void>((resolve) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/mcp/events',
          method: 'GET',
          headers: authHeaders
        },
        (res) => {
          expect(res.statusCode).toBe(200)
          expect(res.headers['content-type']).toContain('text/event-stream')
          res.on('data', (chunk: Buffer) => {
            sseChunks.push(chunk.toString('utf8'))
            if (sseChunks.join('').includes('QUOTE_TEST_DEGRADED') && !sseClosed) {
              // Trigger immediate vault lock -> MUST terminate SSE stream immediately!
              h.guard.lock()
              h.mcp.revokeAllInFlight()
            }
          })
          res.on('end', () => {
            sseClosed = true
            resolve()
          })
          res.on('close', () => {
            sseClosed = true
            resolve()
          })
          // Emit a telemetry event once connected
          setTimeout(() => {
            h.telemetryHub.emit({
              kind: 'quote_degraded',
              severity: 'warn',
              code: 'QUOTE_TEST_DEGRADED',
              source: 'quotes',
              symbol: 'AAPL',
              message: 'Fallback 8362517'
            })
          }, 30)
        }
      )
      req.end()
    })

    await sseEndedPromise
    const sseCombined = sseChunks.join('')
    expect(sseCombined).toContain('event: runtime_health')
    expect(sseCombined).toContain('QUOTE_TEST_DEGRADED')
    expect(sseCombined).not.toContain('8362517')
    expect(sseClosed).toBe(true)
  })

  it('executes MCP v2 read, UI control, self-healing, batch_repair_ledger dryRun + commit + undo_last_agent_action + event:ledgerMutated, and enforces Tier-3 approval gates', async () => {
    const h = await createRuntimeHarness()

    await h.mcp.updateSettings({
      enabled: true,
      accessMode: 'full_control',
      domainPermissions: {
        ledgerRead: true,
        ledgerWrite: true,
        marketSync: true,
        wealthPlanning: true,
        brokerReadPreview: true
      }
    })

    // 1. Read & Diagnostics tools
    const listEv = await h.mcp.handleToolCall(
      'list_ledger_events',
      { limit: 20 },
      { callerAuthOk: true }
    )
    expect(listEv.ok).toBe(true)

    const auditRes = await h.mcp.handleToolCall(
      'audit_ledger_contradictions',
      { asOfDate: '2026-12-15' },
      { callerAuthOk: true }
    )
    expect(auditRes.ok).toBe(true)
    if (auditRes.ok) {
      const findings = auditRes.data.findings as Array<{ ruleCode: string }>
      expect(findings.some((f) => f.ruleCode === 'broad_and_near_duplicates')).toBe(true)
    }

    const coachRes = await h.mcp.handleToolCall(
      'get_beginner_portfolio_brief',
      { asOfDate: '2026-12-15' },
      { callerAuthOk: true }
    )
    expect(coachRes.ok).toBe(true)

    const doctorRes = await h.mcp.handleToolCall(
      'run_system_doctor',
      { includeAudit: true },
      { callerAuthOk: true }
    )
    expect(doctorRes.ok).toBe(true)

    // 2. UI Control & Quote Source Self-Healing
    const uiNavRes = await h.mcp.handleToolCall(
      'navigate_desktop_ui',
      { action: 'navigate', view: 'rebalance', reason: 'Inspect drift' },
      { callerAuthOk: true }
    )
    expect(uiNavRes.ok).toBe(true)

    const switchSrcRes = await h.mcp.handleToolCall(
      'switch_quote_source',
      { preference: 'tencent', reason: 'Self-heal fallback' },
      { callerAuthOk: true }
    )
    expect(switchSrcRes.ok).toBe(true)
    expect(h.getQuoteSourcePref()).toBe('tencent')

    // 3. batch_repair_ledger dryRun=true -> ZERO DB changes & ZERO Undo Journal entries
    const countBefore = h.getRepos().portfolio.listEvents({ limit: 100 }).length
    const dryRunRes = await h.mcp.handleToolCall(
      'batch_repair_ledger',
      {
        dryRun: true,
        operations: [
          {
            action: 'reverse_ledger_event',
            params: { eventId: h.dupDep2Id, reason: 'Remove exact duplicate deposit' }
          }
        ]
      },
      { callerAuthOk: true }
    )
    expect(dryRunRes.ok).toBe(true)
    if (dryRunRes.ok) {
      expect(dryRunRes.data.dryRun).toBe(true)
      expect(dryRunRes.data.appliedCount).toBe(0)
    }
    expect(h.getRepos().portfolio.listEvents({ limit: 100 }).length).toBe(countBefore)
    expect(h.undoJournal.listEntries()).toHaveLength(0)

    // 4. batch_repair_ledger commit (dryRun=false) -> mutates DB, records Undo Journal, emits event:ledgerMutated!
    const mutatedCountBefore = h.mutatedEvents.length
    const commitRes = await h.mcp.handleToolCall(
      'batch_repair_ledger',
      {
        dryRun: false,
        operations: [
          {
            action: 'reverse_ledger_event',
            params: { eventId: h.dupDep2Id, reason: 'Remove exact duplicate deposit' }
          }
        ]
      },
      { callerAuthOk: true }
    )
    expect(commitRes.ok).toBe(true)
    expect(h.getRepos().portfolio.listEvents({ limit: 100 }).length).toBe(countBefore + 1)
    expect(h.mutatedEvents.length).toBeGreaterThan(mutatedCountBefore)
    const undoEntries = h.undoJournal.listEntries()
    expect(undoEntries.length).toBeGreaterThanOrEqual(1)
    const latestUndoId = undoEntries[0].entryId

    // 5. undo_last_agent_action -> restores exact pre-mutation ledger state & emits event:ledgerMutated!
    const undoCallRes = await h.mcp.handleToolCall(
      'undo_last_agent_action',
      { entryId: latestUndoId },
      { callerAuthOk: true }
    )
    expect(undoCallRes.ok).toBe(true)
    expect(h.getRepos().portfolio.listEvents({ limit: 100 }).length).toBe(countBefore)

    // 6. Exercise set_manual_price_or_fx & manage_rebalance_targets & manage_credit_cards_or_bills
    const fxRes = await h.mcp.handleToolCall(
      'set_manual_price_or_fx',
      { kind: 'fx', pair: 'USD/CNY', rateMicros: 7_250_000 },
      { callerAuthOk: true }
    )
    expect(fxRes.ok).toBe(true)

    const cardAcc = h.getRepos().portfolio.upsertAccount({
      name: 'Daily Credit Card Account',
      institution: 'LocalBank',
      accountType: 'credit_card',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: h.getRepos().portfolio.listGroups()[0].id
    })
    const cardRes = await h.mcp.handleToolCall(
      'manage_credit_cards_or_bills',
      {
        action: 'upsert_card',
        payload: {
          accountId: cardAcc.id,
          cardName: 'Daily Cashback Card',
          issuer: 'LocalBank',
          last4: '4321',
          creditLimitMinor: 5_000_000,
          currency: 'CNY',
          statementDay: 1,
          dueDayType: 'fixed_day',
          dueDayValue: 20,
          dueMonthOffset: 'same_month',
          defaultCashAccountId: h.account.id,
          repayMode: 'manual',
          remindDays: [3, 1, 0],
          remindTimeHhmm: '09:00',
          active: true
        }
      },
      { callerAuthOk: true }
    )
    expect(cardRes.ok).toBe(true)

    const rebalRes = await h.mcp.handleToolCall(
      'manage_rebalance_targets',
      {
        groupScopeKey: 'ALL',
        targetLevel: 'asset_class',
        templateName: 'Core Balanced',
        targetWeightsBps: { equity_cn: 6000, cash: 4000 },
        driftThresholdBps: 500
      },
      { callerAuthOk: true }
    )
    expect(rebalRes.ok).toBe(true)

    const splitRes = await h.mcp.handleToolCall(
      'apply_stock_split',
      {
        assetId: h.asset.id,
        eventDate: '2026-08-01',
        ratioNumerator: 2,
        ratioDenominator: 1,
        note: '2-for-1 split test'
      },
      { callerAuthOk: true }
    )
    expect(splitRes.ok).toBe(true)

    // 7. Tier-3 Ironclad Human Approval Enforcement:
    // Destructive tool MUST NOT auto-execute; pauses for human modal approval & times out when unapproved!
    const destPromise = h.mcp.handleToolCall(
      'destructive_delete_entity',
      { entityKind: 'asset', id: h.asset.id, reason: 'Tier 3 modal test' },
      { callerAuthOk: true }
    )
    // Wait briefly so approval request is registered
    await new Promise((r) => setTimeout(r, 30))
    expect(h.approvals.length).toBeGreaterThanOrEqual(1)
    const destRes = await destPromise
    expect(destRes.ok).toBe(false)
    if (!destRes.ok) {
      expect(['APPROVAL_TIMEOUT', 'APPROVAL_REJECTED', 'APPROVAL_CANCELLED']).toContain(destRes.code)
    }

    // Plan A Broker Live Order MUST route to requestLiveTradeApproval (human modal), NEVER autonomous execution!
    expect(h.mcp.getSettings().domainPermissions?.liveTradeApproval).toBe(false)
    const brokerOrderRes = await h.mcp.handleToolCall(
      'request_broker_live_order',
      {
        provider: 'ibkr',
        accountId: 'U123456',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 1,
        orderType: 'LMT',
        limitPrice: 180
      },
      { callerAuthOk: true }
    )
    expect(brokerOrderRes.ok).toBe(true)
    if (brokerOrderRes.ok) {
      expect(brokerOrderRes.data.humanConfirmationRequired).toBe(true)
      expect(brokerOrderRes.data.executedDirectly).toBe(false)
      expect(JSON.stringify(brokerOrderRes.data)).not.toContain('secret-nonce-never-exposed-to-mcp')
    }
    expect(h.brokerApprovalCalls).toHaveBeenCalledTimes(1)
  })
})

describe('Pre-Release Hardening — Pause Takeover, Auto-Repair Atomicity, Undo WriteGate/Lifecycle, Credit Card Zod & SSE ledgerRead Gate', () => {
  it('[P1-3] enforces pauseTakeover() server-side across UiControlBridge, MCP write/UI/destructive/broker tools, and IPC repair while allowing reads & undo', async () => {
    const h = await createRuntimeHarness()
    await h.mcp.updateSettings({
      enabled: true,
      accessMode: 'full_control',
      domainPermissions: {
        ledgerRead: true,
        ledgerWrite: true,
        marketSync: true,
        wealthPlanning: true,
        brokerReadPreview: true
      }
    })

    // First perform one write while unpaused so an undo snapshot exists
    const initialWrite = await h.mcp.handleToolCall(
      'reverse_ledger_event',
      { eventId: h.dupDep2Id, reason: 'Pre-pause repair' },
      { callerAuthOk: true }
    )
    expect(initialWrite.ok).toBe(true)
    expect(h.undoJournal.listEntries({ includeUndone: false })).toHaveLength(1)

    // Register IPC handlers with a direct guard wrapper to test AGENT_RUNTIME_APPLY_SAFE_REPAIR server-side
    const trustedFrame = { url: 'file:///index.html' }
    const ipcGuard = new SecurityGuard({
      lockStore: new DeviceLockStore(resolveLockConfigPath(h.paths.securityDir)),
      getTrustedMainFrame: () => trustedFrame,
      isPackaged: false
    })
    const ipcHandlers = new Map<string, (payload: unknown) => Promise<unknown>>()
    const register: IpcRegisterFn = (channel, opts, handler) => {
      ipcHandlers.set(channel, async (payload) =>
        ipcGuard.runGuardedIpc(
          { senderFrame: trustedFrame },
          { channel, ...opts },
          () => handler(payload, {} as never)
        )
      )
    }
    registerAgentRuntimeIpcHandlers({
      register,
      guard: ipcGuard,
      requireRepos: () => h.getRepos(),
      getEngine: () => h.getEngine(),
      ohlcvService: {} as never,
      runtimeTelemetryHub: h.telemetryHub,
      agentUndoJournal: h.undoJournal,
      uiControlBridge: h.uiBridge,
      markLedgerMutated: () => {
        ipcGuard.bumpLedgerGeneration()
      },
      runExclusiveDbLifecycle: (fn) => fn(),
      nowProvider: () => new Date('2026-12-15T10:00:00.000Z')
    })

    // Pause takeover!
    const pausedState = h.uiBridge.pauseTakeover()
    expect(pausedState.paused).toBe(true)
    expect(pausedState.active).toBe(false)

    // 1. UiControlBridge.beginTask MUST NOT flip active: true when paused
    const afterBegin = h.uiBridge.beginTask({
      actorLabel: 'MCP Agent',
      taskZh: '不应启动的任务',
      taskEn: 'Should not activate'
    })
    expect(afterBegin.paused).toBe(true)
    expect(afterBegin.active).toBe(false)
    expect(afterBegin.currentTaskEn).toBeNull()

    // 2. UiControlBridge.dispatchUiCommand MUST throw AGENT_TAKEOVER_PAUSED when paused
    const dispatched: string[] = []
    h.uiBridge.onUiCommand((c) => dispatched.push(c.commandId))
    try {
      h.uiBridge.dispatchUiCommand({ action: 'navigate', view: 'rebalance' })
      expect.unreachable('dispatchUiCommand must throw while paused')
    } catch (err) {
      expect((err as { code?: string }).code).toBe('AGENT_TAKEOVER_PAUSED')
    }
    expect(dispatched).toHaveLength(0)

    // 3. MCP write, UI-control, destructive & broker_trade tools MUST fail with AGENT_TAKEOVER_PAUSED
    for (const [tool, args] of [
      ['navigate_desktop_ui', { action: 'navigate', view: 'holdings' }],
      ['switch_quote_source', { preference: 'yahoo' }],
      [
        'batch_repair_ledger',
        {
          dryRun: false,
          operations: [{ action: 'set_manual_fx', params: { pair: 'USD/CNY', rateMicros: 7_300_000 } }]
        }
      ],
      ['destructive_delete_entity', { entityKind: 'asset', id: h.asset.id, reason: 'Paused check' }],
      [
        'request_broker_live_order',
        {
          provider: 'ibkr',
          accountId: 'U123456',
          action: 'BUY',
          symbol: 'AAPL',
          quantity: 1,
          orderType: 'LMT',
          limitPrice: 180
        }
      ]
    ] as const) {
      const blocked = await h.mcp.handleToolCall(tool, { ...args }, { callerAuthOk: true })
      expect(blocked.ok, `${tool} should be blocked while paused`).toBe(false)
      if (!blocked.ok) {
        expect(blocked.code, `${tool} code`).toBe('AGENT_TAKEOVER_PAUSED')
      }
    }

    // 4. IPC non-dryRun agentRuntime:applySafeRepair MUST fail with AGENT_TAKEOVER_PAUSED (dryRun still allowed)
    const applyIpc = ipcHandlers.get(IPC_CHANNELS.AGENT_RUNTIME_APPLY_SAFE_REPAIR)!
    const ipcBlocked = (await applyIpc({
      dryRun: false,
      operations: [{ action: 'set_manual_fx', params: { pair: 'USD/CNY', rateMicros: 7_300_000 } }]
    })) as { ok: boolean; error?: string }
    expect(ipcBlocked.ok).toBe(false)
    expect(ipcBlocked.error).toBe('AGENT_TAKEOVER_PAUSED')

    const ipcDryRun = (await applyIpc({
      dryRun: true,
      operations: [{ action: 'set_manual_fx', params: { pair: 'USD/CNY', rateMicros: 7_300_000 } }]
    })) as { ok: boolean }
    expect(ipcDryRun.ok).toBe(true)

    // 5. Pure read tools AND undo_last_agent_action MUST STILL WORK while paused!
    const readRes = await h.mcp.handleToolCall(
      'list_ledger_events',
      { limit: 10 },
      { callerAuthOk: true }
    )
    expect(readRes.ok).toBe(true)

    const undoRes = await h.mcp.handleToolCall('undo_last_agent_action', {}, { callerAuthOk: true })
    expect(undoRes.ok).toBe(true)

    // 6. Resuming takeover restores UI-control & write tools
    h.uiBridge.resumeTakeover()
    const resumedNav = await h.mcp.handleToolCall(
      'navigate_desktop_ui',
      { action: 'navigate', view: 'rebalance' },
      { callerAuthOk: true }
    )
    expect(resumedNav.ok).toBe(true)
  })

  it('[P1-4] sets dryRunSupported=false on manual-input findings, rejects invalid repair ops with zero orphan snapshots, and rolls back atomically on mid-batch failure', async () => {
    const h = await createRuntimeHarness()

    // 1. Auditor dryRunSupported=false checks for manual-input findings
    const fxAsset = h.getRepos().portfolio.upsertAsset({
      symbol: 'EURTEST',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Euro Test Corp',
      currency: 'EUR',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: h.account.id,
      groupId: h.getRepos().portfolio.listGroups()[0].id
    })
    const eventsForAudit = h.getRepos().portfolio.listEvents({ limit: 100 })
    // Synthesize findings covering confirm_pending_fund, set_manual_fx(refFx=null), zero_unit_price & abnormal_fee_ratio
    const syntheticEvents = [
      ...eventsForAudit,
      {
        event: {
          id: 'evt-stuck-fund',
          eventType: 'FUND_SUBSCRIBE_PENDING' as const,
          eventDate: '2026-11-01',
          seqInDay: 1,
          reversesEventId: null,
          transferPairId: null,
          relatedEventId: null,
          source: 'manual' as const,
          institutionCode: null,
          externalAccountRef: null,
          externalTxId: null,
          contentFingerprint: 'fp-stuck',
          note: null,
          createdAt: '2026-11-01T00:00:00.000Z'
        },
        positionEntries: [
          {
            id: 'pos-stuck-fund',
            eventId: 'evt-stuck-fund',
            assetId: h.asset.id,
            accountId: h.account.id,
            groupIdSnapshot: h.account.groupId,
            includeInInvestmentSnapshot: true,
            quantityDeltaScaled: 0,
            unitPriceScaled: 0,
            grossAmountMinor: 100_000,
            feeMinor: 0,
            taxMinor: 0,
            currency: 'CNY' as const,
            txFxRateMicros: 1_000_000,
            baseAmountMinor: 100_000,
            costBasisOverrideMinor: null,
            pendingStatus: 'pending_confirm' as const
          }
        ],
        cashEntries: [],
        cashCheckpoints: [],
        calibrationEntries: [],
        journal: null
      },
      {
        event: {
          id: 'evt-missing-eur-fx',
          eventType: 'BUY' as const,
          eventDate: '2026-11-10',
          seqInDay: 1,
          reversesEventId: null,
          transferPairId: null,
          relatedEventId: null,
          source: 'manual' as const,
          institutionCode: null,
          externalAccountRef: null,
          externalTxId: null,
          contentFingerprint: 'fp-eur',
          note: null,
          createdAt: '2026-11-10T00:00:00.000Z'
        },
        positionEntries: [
          {
            id: 'pos-eur-1',
            eventId: 'evt-missing-eur-fx',
            assetId: fxAsset.id,
            accountId: h.account.id,
            groupIdSnapshot: h.account.groupId,
            includeInInvestmentSnapshot: true,
            quantityDeltaScaled: 10 * QTY_SCALE,
            unitPriceScaled: 0, // triggers zero_unit_price
            grossAmountMinor: 100_000,
            feeMinor: 0,
            taxMinor: 0,
            currency: 'EUR' as const,
            txFxRateMicros: 1_000_000, // placeholder 1.0 + baseAmountMinor=0 with no EUR/CNY fxRate -> refFx === null
            baseAmountMinor: 0,
            costBasisOverrideMinor: null,
            pendingStatus: 'settled' as const
          }
        ],
        cashEntries: [],
        cashCheckpoints: [],
        calibrationEntries: [],
        journal: null
      },
      {
        event: {
          id: 'evt-high-fee',
          eventType: 'BUY' as const,
          eventDate: '2026-11-12',
          seqInDay: 1,
          reversesEventId: null,
          transferPairId: null,
          relatedEventId: null,
          source: 'manual' as const,
          institutionCode: null,
          externalAccountRef: null,
          externalTxId: null,
          contentFingerprint: 'fp-fee',
          note: null,
          createdAt: '2026-11-12T00:00:00.000Z'
        },
        positionEntries: [
          {
            id: 'pos-high-fee',
            eventId: 'evt-high-fee',
            assetId: h.asset.id,
            accountId: h.account.id,
            groupIdSnapshot: h.account.groupId,
            includeInInvestmentSnapshot: true,
            quantityDeltaScaled: 1 * QTY_SCALE,
            unitPriceScaled: 100 * PRICE_SCALE,
            grossAmountMinor: 10_000,
            feeMinor: 2_500, // 25% fee ratio
            taxMinor: 0,
            currency: 'CNY' as const,
            txFxRateMicros: 1_000_000,
            baseAmountMinor: 10_000,
            costBasisOverrideMinor: null,
            pendingStatus: 'settled' as const
          }
        ],
        cashEntries: [],
        cashCheckpoints: [],
        calibrationEntries: [],
        journal: null
      }
    ]
    const auditReport = auditLedgerContradictions({
      events: syntheticEvents,
      accounts: h.getRepos().portfolio.listAccounts({ includeArchived: true }),
      assets: h.getRepos().portfolio.listAssets({ includeArchived: true }),
      baseCurrency: 'CNY',
      asOfDate: '2026-12-15',
      fxRates: [] // EUR/CNY refFx === null!
    })
    const stuckFund = auditReport.findings.find((f) => f.evidence.kind === 'stuck_pending_fund')
    const missingEurFx = auditReport.findings.find(
      (f) => f.ruleCode === 'missing_or_stale_tx_fx' && f.eventIds.includes('evt-missing-eur-fx')
    )
    const zeroPrice = auditReport.findings.find((f) => f.evidence.kind === 'zero_unit_price')
    const highFee = auditReport.findings.find((f) => f.evidence.kind === 'abnormal_fee_ratio')
    expect(stuckFund?.repairSuggestion?.dryRunSupported).toBe(false)
    expect(missingEurFx?.repairSuggestion?.dryRunSupported).toBe(false)
    expect(zeroPrice?.repairSuggestion?.dryRunSupported).toBe(false)
    expect(highFee?.repairSuggestion?.dryRunSupported).toBe(false)

    // 2. executeSafeRepairBatch rejects malformed ops BEFORE capturing any snapshot (zero orphan snapshots!)
    const invalidBatches = [
      [{ action: 'confirm_pending_fund' as const, params: { pendingEventId: 'evt-stuck-fund' } }],
      [{ action: 'set_manual_fx' as const, params: { pair: 'USD/CNY' } }],
      [{ action: 'edit_ledger_event' as const, params: { eventId: h.buyEventId } }],
      [
        {
          action: 'apply_stock_split' as const,
          params: { assetId: h.asset.id, eventDate: '2026-08-01', ratioNumerator: 0, ratioDenominator: 1 }
        }
      ]
    ]
    for (const operations of invalidBatches) {
      const res = await executeSafeRepairBatch(
        {
          portfolio: h.getRepos().portfolio,
          obligations: h.getRepos().obligations,
          wealthPlanner: h.getRepos().wealthPlanner,
          engine: h.getEngine()
        },
        { dryRun: false, operations },
        { undoJournal: h.undoJournal, actorLabel: 'Test' }
      )
      expect(res.appliedCount).toBe(0)
      expect(res.failedCount).toBe(1)
      expect(res.undoEntryId).toBeNull()
      expect(res.results[0].status).toBe('error')
    }
    expect(h.undoJournal.listEntries({ includeUndone: true })).toHaveLength(0)

    // 3. Atomic rollback on mid-batch failure: op 0 succeeds (reverses dupDep2), op 1 throws (nonexistent eventId)
    // -> SQLite MUST roll back completely to pre-batch row count AND leave ZERO orphan snapshots!
    const eventCountBefore = h.getRepos().portfolio.listEvents({ limit: 100 }).length
    const midBatchRes = await executeSafeRepairBatch(
      {
        portfolio: h.getRepos().portfolio,
        obligations: h.getRepos().obligations,
        wealthPlanner: h.getRepos().wealthPlanner,
        engine: h.getEngine()
      },
      {
        dryRun: false,
        operations: [
          { action: 'reverse_ledger_event', params: { eventId: h.dupDep2Id, reason: 'Op 0' } },
          { action: 'reverse_ledger_event', params: { eventId: 'evt-nonexistent-boom', reason: 'Op 1 fails' } }
        ]
      },
      { undoJournal: h.undoJournal, actorLabel: 'Test' }
    )
    expect(midBatchRes.appliedCount).toBe(0)
    expect(midBatchRes.failedCount).toBe(1)
    expect(midBatchRes.undoEntryId).toBeNull()
    expect(midBatchRes.results[0].status).toBe('skipped')
    expect(midBatchRes.results[1].status).toBe('error')

    // SQLite row count MUST equal exact pre-batch count (op 0 rolled back!)
    expect(h.getRepos().portfolio.listEvents({ limit: 100 }).length).toBe(eventCountBefore)
    // ZERO orphan snapshots in index.json or on disk!
    expect(h.undoJournal.listEntries({ includeUndone: true })).toHaveLength(0)
    const undoDir = h.undoJournal.getUndoDir('real')
    const leftoverDbs = fs.existsSync(undoDir)
      ? fs.readdirSync(undoDir).filter((f) => f.endsWith('.db'))
      : []
    expect(leftoverDbs).toHaveLength(0)
  })

  it('[P1-5] keeps WriteGate draining until onRestored completes and routes MCP undo_last_agent_action through exclusive DB lifecycle wrapper', async () => {
    const h = await createRuntimeHarness()
    let observedWriteGateInOnRestored: string | null = null
    let exclusiveLifecycleCalls = 0
    let currentEngine = h.getEngine()
    let currentRepos = h.getRepos()

    const isolatedUndoJournal = new AgentUndoJournal({
      storagePaths: h.paths,
      getActiveProfile: () => 'real',
      getCurrentEngine: () => currentEngine,
      getCurrentDbHealth: () => 'healthy',
      writeGate: h.writeGate,
      nowProvider: () => new Date('2026-12-15T10:00:00.000Z'),
      onRestored: async ({ engine: restoredEngine }) => {
        observedWriteGateInOnRestored = h.writeGate.getState()
        // While onRestored runs, WriteGate MUST still be 'draining' (rejecting concurrent writes!)
        expect(() => h.writeGate.acquireWriteLease()).toThrow()
        currentEngine = restoredEngine
        openEngines.push(restoredEngine)
        currentRepos = createRepositories(restoredEngine, {
          nowProvider: () => new Date('2026-12-15T10:00:00.000Z'),
          writeGate: h.writeGate
        })
        return { ledgerGeneration: h.guard.bumpLedgerGeneration() }
      }
    })

    const snap = isolatedUndoJournal.captureBeforeMutation({
      toolName: 'reverse_ledger_event',
      summaryZh: '测试回滚门禁',
      summaryEn: 'Test undo WriteGate drain'
    })
    currentRepos.portfolio.reverseEvent(h.dupDep2Id, 'Mutate after snapshot')

    // Wire MCP with an explicit exclusive DB lifecycle wrapper (`undoAgentAction`)
    const mcpWithExclusiveUndo = new McpService({
      securityDir: h.paths.securityDir,
      guard: h.guard,
      nowProvider: () => new Date('2026-12-15T10:00:00.000Z'),
      agentUndoJournal: isolatedUndoJournal,
      withAuthorizedRepos: async (fn) =>
        fn({
          portfolio: currentRepos.portfolio,
          agentUndoJournal: isolatedUndoJournal,
          undoAgentAction: async (input) => {
            exclusiveLifecycleCalls += 1
            return isolatedUndoJournal.undoAction(input?.entryId)
          }
        })
    })
    activeMcps.push(mcpWithExclusiveUndo)
    await mcpWithExclusiveUndo.updateSettings({
      enabled: true,
      accessMode: 'full_control',
      domainPermissions: {
        ledgerRead: true,
        ledgerWrite: true,
        marketSync: true,
        wealthPlanning: true,
        brokerReadPreview: true
      }
    })

    const mcpUndoRes = await mcpWithExclusiveUndo.handleToolCall(
      'undo_last_agent_action',
      { entryId: snap.entryId },
      { callerAuthOk: true }
    )
    expect(mcpUndoRes.ok).toBe(true)
    expect(exclusiveLifecycleCalls).toBe(1)
    expect(observedWriteGateInOnRestored).toBe('draining')
    // AFTER onRestored finishes, WriteGate MUST be released back to 'open'
    expect(h.writeGate.getState()).toBe('open')
    const releaseLease = h.writeGate.acquireWriteLease()
    releaseLease()

    // Also verify IPC AGENT_RUNTIME_APPLY_SAFE_REPAIR mid-batch rollback completes without WriteGate deadlock
    // when backed by the real SecurityGuard + createGuardWriteGateBridge!
    const trustedFrame = { url: 'file:///index.html' }
    const realGuard = new SecurityGuard({
      lockStore: new DeviceLockStore(resolveLockConfigPath(h.paths.securityDir)),
      getTrustedMainFrame: () => trustedFrame,
      isPackaged: false
    })
    const guardBridge = createGuardWriteGateBridge(realGuard)
    let ipcEngine = currentEngine
    let ipcRepos = currentRepos
    const ipcUndoJournal = new AgentUndoJournal({
      storagePaths: h.paths,
      getActiveProfile: () => 'real',
      getCurrentEngine: () => ipcEngine,
      getCurrentDbHealth: () => realGuard.getDbHealth(),
      writeGate: guardBridge,
      nowProvider: () => new Date('2026-12-15T10:00:00.000Z'),
      onRestored: ({ engine: restoredEngine }) => {
        expect(realGuard.getWriteGate()).toBe('draining')
        ipcEngine = restoredEngine
        openEngines.push(restoredEngine)
        ipcRepos = createRepositories(restoredEngine, {
          nowProvider: () => new Date('2026-12-15T10:00:00.000Z'),
          writeGate: guardBridge
        })
        return { ledgerGeneration: realGuard.bumpLedgerGeneration() }
      }
    })
    let lifecycleLockActive = false
    let lifecycleInvocations = 0
    const ipcMap = new Map<string, (payload: unknown) => Promise<unknown>>()
    registerAgentRuntimeIpcHandlers({
      register: (ch, opts, handler) => {
        ipcMap.set(ch, async (payload) =>
          realGuard.runGuardedIpc({ senderFrame: trustedFrame }, { channel: ch, ...opts }, () =>
            handler(payload, {} as never)
          )
        )
      },
      guard: realGuard,
      requireRepos: () => ipcRepos,
      getEngine: () => ipcEngine,
      ohlcvService: {} as never,
      runtimeTelemetryHub: h.telemetryHub,
      agentUndoJournal: ipcUndoJournal,
      uiControlBridge: new UiControlBridge({ nowProvider: () => new Date('2026-12-15T10:00:00.000Z') }),
      markLedgerMutated: () => {
        realGuard.bumpLedgerGeneration()
      },
      runExclusiveDbLifecycle: async (fn) => {
        expect(lifecycleLockActive).toBe(false)
        lifecycleLockActive = true
        lifecycleInvocations += 1
        try {
          return await fn()
        } finally {
          lifecycleLockActive = false
        }
      },
      nowProvider: () => new Date('2026-12-15T10:00:00.000Z')
    })

    const beforeIpcEvents = ipcRepos.portfolio.listEvents({ limit: 100 }).length
    const applyIpc = ipcMap.get(IPC_CHANNELS.AGENT_RUNTIME_APPLY_SAFE_REPAIR)!
    const ipcRollbackRes = (await applyIpc({
      dryRun: false,
      operations: [
        { action: 'reverse_ledger_event', params: { eventId: h.dupDep2Id, reason: 'Op 0' } },
        { action: 'reverse_ledger_event', params: { eventId: 'evt-missing-ipc-boom', reason: 'Op 1' } }
      ]
    })) as { ok: boolean; data?: { appliedCount: number; failedCount: number; undoEntryId: string | null } }
    expect(ipcRollbackRes.ok).toBe(true)
    expect(ipcRollbackRes.data?.appliedCount).toBe(0)
    expect(ipcRollbackRes.data?.failedCount).toBe(1)
    expect(ipcRollbackRes.data?.undoEntryId).toBeNull()
    expect(lifecycleInvocations).toBe(1)
    expect(realGuard.getWriteGate()).toBe('open')
    expect(ipcRepos.portfolio.listEvents({ limit: 100 }).length).toBe(beforeIpcEvents)
  })

  it('[P1-6] validates all 4 manage_credit_cards_or_bills actions with Zod schemas and fails cleanly with INVALID_ARGUMENT', async () => {
    const h = await createRuntimeHarness()
    await h.mcp.updateSettings({
      enabled: true,
      accessMode: 'full_control',
      domainPermissions: {
        ledgerRead: true,
        ledgerWrite: true,
        marketSync: true,
        wealthPlanning: true,
        brokerReadPreview: true
      }
    })

    const malformedCases: Array<{ action: string; payload: Record<string, unknown> }> = [
      {
        action: 'upsert_card',
        payload: {
          accountId: h.account.id,
          cardName: 'Bad Card',
          issuer: 'Bank',
          last4: '12', // invalid: must be 4 digits
          creditLimitMinor: -100
        }
      },
      {
        action: 'upsert_statement',
        payload: {
          cardId: 'card-1',
          cycleKey: '2026-99', // invalid month
          statementDate: 'not-a-date',
          dueDate: '2026-12-20'
        }
      },
      {
        action: 'record_repayment',
        payload: {
          targetKind: 'card_statement',
          cashAccountId: h.account.id,
          billCurrency: 'CNY',
          billOffsetMinor: 0, // invalid: must be positive int
          cashCurrency: 'CNY',
          cashDeductedMinor: 100,
          fxRateMicros: 1_000_000,
          paidDate: '2026-12-15',
          idempotencyKey: '' // invalid: empty
        }
      },
      {
        action: 'record_card_activity',
        payload: {
          accountId: h.account.id,
          kind: 'wire_transfer', // invalid enum
          amountMinor: -50,
          currency: 'CNY',
          date: '2026-12-15',
          extraUnexpectedField: true // strict schema rejects unknown keys
        }
      }
    ]

    for (const tc of malformedCases) {
      const res = await h.mcp.handleToolCall(
        'manage_credit_cards_or_bills',
        tc,
        { callerAuthOk: true }
      )
      expect(res.ok, `${tc.action} should fail validation`).toBe(false)
      if (!res.ok) {
        expect(res.code, `${tc.action} error code`).toBe('INVALID_ARGUMENT')
      }
    }
    // Pre-validation rejected all 4 malformed payloads BEFORE creating any Undo Journal snapshots!
    expect(h.undoJournal.listEntries({ includeUndone: true })).toHaveLength(0)
  })

  it('[P2-1] rejects SSE /mcp/events with 403 MCP_DOMAIN_DISABLED when ledgerRead is false and disconnects active streams on revocation', async () => {
    const h = await createRuntimeHarness()
    await h.mcp.updateSettings({
      enabled: true,
      httpEnabled: true,
      httpPort: 0,
      accessMode: 'privacy_ratio_only',
      domainPermissions: { ledgerRead: false }
    })
    const port = h.mcp.getBoundHttpPort()!
    const { token } = h.mcp.rotateToken()
    const authHeaders = { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token}` }

    // 1. Opening GET /mcp/events when ledgerRead=false MUST fail with 403 MCP_DOMAIN_DISABLED
    const denied = await httpGetRaw({
      port,
      path: '/mcp/events',
      headers: authHeaders
    })
    expect(denied.status).toBe(403)
    expect(JSON.parse(denied.body)).toMatchObject({ error: 'MCP_DOMAIN_DISABLED' })

    // 2. Re-enable ledgerRead -> connect SSE -> disable ledgerRead -> MUST immediately close active SSE stream!
    await h.mcp.updateSettings({ domainPermissions: { ledgerRead: true } })
    let disconnected = false
    const sseClosedPromise = new Promise<void>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/mcp/events',
          method: 'GET',
          headers: authHeaders
        },
        (res) => {
          expect(res.statusCode).toBe(200)
          res.once('data', () => {
            expect(h.mcp.getActiveSseClientCount()).toBe(1)
            void h.mcp.updateSettings({ domainPermissions: { ledgerRead: false } }).catch(reject)
          })
          res.on('end', () => {
            disconnected = true
            resolve()
          })
          res.on('close', () => {
            disconnected = true
            resolve()
          })
        }
      )
      req.on('error', reject)
      req.end()
    })

    await sseClosedPromise
    expect(disconnected).toBe(true)
    expect(h.mcp.getActiveSseClientCount()).toBe(0)
  })

  it('[R2-P1-1] HTTP POST /mcp batch_repair_ledger mid-batch rollback returns HTTP 200 (not 423 LOCKED_OR_REVOKED) with blockedByLockCount=0', async () => {
    const h = await createRuntimeHarness()
    await h.mcp.updateSettings({
      enabled: true,
      httpEnabled: true,
      httpPort: 0,
      accessMode: 'full_control',
      domainPermissions: {
        ledgerRead: true,
        ledgerWrite: true,
        marketSync: true,
        wealthPlanning: true,
        brokerReadPreview: true
      }
    })
    const port = h.mcp.getBoundHttpPort()!
    const { token } = h.mcp.rotateToken()
    const headers = {
      Host: `127.0.0.1:${port}`,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    }

    const args = {
      dryRun: false,
      operations: [
        { action: 'set_manual_fx', params: { pair: 'USD/CNY', rateMicros: 7_450_000 } },
        { action: 'reverse_ledger_event', params: { eventId: 'non-existent-event-for-http-rollback' } }
      ]
    }

    // 1. JSON-RPC tools/call path
    const rpcRes = await httpPostRaw({
      port,
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 77,
        method: 'tools/call',
        params: { name: 'batch_repair_ledger', arguments: args }
      })
    })
    expect(rpcRes.status).toBe(200)
    const rpcJson = JSON.parse(rpcRes.body) as {
      result?: { structuredContent?: { appliedCount: number; failedCount: number; undoEntryId: string | null } }
    }
    expect(rpcJson.result?.structuredContent?.appliedCount).toBe(0)
    expect(rpcJson.result?.structuredContent?.failedCount).toBe(1)
    expect(rpcJson.result?.structuredContent?.undoEntryId).toBeNull()
    expect(h.mcp.getStatus().blockedByLockCount).toBe(0)

    // 2. Direct { tool, args } HTTP path
    const directRes = await httpPostRaw({
      port,
      headers,
      body: JSON.stringify({ tool: 'batch_repair_ledger', args })
    })
    expect(directRes.status).toBe(200)
    const directJson = JSON.parse(directRes.body) as {
      ok: boolean
      data?: { appliedCount: number; failedCount: number; undoEntryId: string | null }
    }
    expect(directJson.ok).toBe(true)
    expect(directJson.data?.appliedCount).toBe(0)
    expect(directJson.data?.failedCount).toBe(1)
    expect(directJson.data?.undoEntryId).toBeNull()
    expect(h.mcp.getStatus().blockedByLockCount).toBe(0)
    expect(h.undoJournal.listEntries({ includeUndone: true })).toHaveLength(0)
  })

  it('[R2-P2-3] failed MCP write tool discards unused undo snapshot and does not display phantom HUD undo banner', async () => {
    const h = await createRuntimeHarness()
    await h.mcp.updateSettings({
      enabled: true,
      accessMode: 'full_control',
      domainPermissions: {
        ledgerRead: true,
        ledgerWrite: true,
        marketSync: true,
        wealthPlanning: true,
        brokerReadPreview: true
      }
    })

    const failed = await h.mcp.handleToolCall(
      'edit_ledger_event',
      { eventId: 'missing-evt-id-does-not-exist', note: 'Should fail cleanly' },
      { callerAuthOk: true }
    )
    expect(failed.ok).toBe(false)
    expect(h.undoJournal.listEntries({ includeUndone: true })).toHaveLength(0)
    expect(h.uiBridge.getTakeoverState().lastUndoEntryId).toBeNull()
  })

  it('[R2-P1-2] redacted audit suggestions are non-executable, sentinel params are rejected, and IPC repair blocks under privacyBlur', async () => {
    const h = await createRuntimeHarness()
    const rawReport = auditLedgerContradictions({
      accounts: h.getRepos().portfolio.listAccounts({ includeArchived: true }),
      assets: h.getRepos().portfolio.listAssets({ includeArchived: true }),
      events: h.getRepos().portfolio.listEvents({ limit: 100 }),
      fxRates: [],
      baseCurrency: 'CNY',
      asOfDate: '2026-12-15'
    })
    const redacted = redactAuditReportForPrivacy(rawReport, { sensitiveLabels: ['Broker'] })
    expect(redacted.redacted).toBe(true)
    for (const f of redacted.findings) {
      if (f.repairSuggestion) {
        expect(f.repairSuggestion.dryRunSupported).toBe(false)
        expect(f.repairSuggestion.params).toEqual({})
      }
    }

    // Sentinel rejection in validateSafeRepairOp
    const sentinelErr = validateSafeRepairOp(
      { action: 'reverse_ledger_event', params: { eventId: 'evt-1', reason: '[redacted] reason' } },
      0
    )
    expect(sentinelErr.ok).toBe(false)
    const amountSentinelErr = validateSafeRepairOp(
      { action: 'edit_ledger_event', params: { eventId: 'evt-[amount]', note: 'clean' } },
      0
    )
    expect(amountSentinelErr.ok).toBe(false)

    // Server-side privacyBlur gate on AGENT_RUNTIME_APPLY_SAFE_REPAIR
    const trustedFrame = { url: 'file:///index.html' }
    const ipcGuard = new SecurityGuard({
      lockStore: new DeviceLockStore(resolveLockConfigPath(h.paths.securityDir)),
      getTrustedMainFrame: () => trustedFrame,
      isPackaged: false
    })
    ipcGuard.setPrivacyBlur(true)
    const ipcHandlers = new Map<string, (payload: unknown) => Promise<unknown>>()
    const register: IpcRegisterFn = (channel, opts, handler) => {
      ipcHandlers.set(channel, async (payload) =>
        ipcGuard.runGuardedIpc(
          { senderFrame: trustedFrame },
          { channel, ...opts },
          () => handler(payload, {} as never)
        )
      )
    }
    registerAgentRuntimeIpcHandlers({
      register,
      guard: ipcGuard,
      requireRepos: () => h.getRepos(),
      getEngine: () => h.getEngine(),
      ohlcvService: {} as never,
      runtimeTelemetryHub: h.telemetryHub,
      agentUndoJournal: h.undoJournal,
      uiControlBridge: h.uiBridge,
      markLedgerMutated: () => {
        ipcGuard.bumpLedgerGeneration()
      },
      runExclusiveDbLifecycle: (fn) => fn(),
      nowProvider: () => new Date('2026-12-15T10:00:00.000Z')
    })

    const applyIpc = ipcHandlers.get(IPC_CHANNELS.AGENT_RUNTIME_APPLY_SAFE_REPAIR)!
    const blocked = (await applyIpc({
      dryRun: false,
      operations: [{ action: 'set_manual_fx', params: { pair: 'USD/CNY', rateMicros: 7_300_000 } }]
    })) as { ok: boolean; error?: string }
    expect(blocked.ok).toBe(false)
    expect(blocked.error).toBe('VALIDATION_ERROR')
  })

  it('[R3-1 + R4-P2-1] manage_paper_execution real write & v1 available:false skip/discard undo snapshots, and failed undo resets HUD active=false', async () => {
    const h = await createRuntimeHarness()
    await h.mcp.updateSettings({
      enabled: true,
      accessMode: 'full_control',
      domainPermissions: {
        ledgerRead: true,
        ledgerWrite: true,
        marketSync: true,
        wealthPlanning: true,
        brokerReadPreview: true
      }
    })

    // 1. Real paper-DB mutation via wired autoExecutionService.upsertRule must NOT snapshot gildstep.db
    const paperRes = await h.mcp.handleToolCall(
      'manage_paper_execution',
      {
        action: 'upsert_rule',
        executionMode: 'paper',
        symbol: '600519',
        market: 'CN_A',
        name: 'Pullback Paper Rule',
        side: 'buy',
        ruleKind: 'pullback_buy',
        quantityShares: 100,
        limitPriceScaled: 1500 * PRICE_SCALE
      },
      { callerAuthOk: true }
    )
    expect(paperRes.ok).toBe(true)
    if (paperRes.ok) {
      expect((paperRes.data as Record<string, unknown>).available).not.toBe(false)
      expect((paperRes.data as Record<string, unknown>).undoEntryId).toBeUndefined()
    }
    expect(h.undoJournal.listEntries({ includeUndone: true })).toHaveLength(0)
    expect(h.uiBridge.getTakeoverState().lastUndoEntryId).toBeNull()
    expect(h.uiBridge.getTakeoverState().active).toBe(false)

    // 2. Non-mutating v1 write (`available: false`, unwired researchSessions) discards pre-captured snapshot
    const unwiredRes = await h.mcp.handleToolCall(
      'save_research_session_note',
      {
        symbol: '600519',
        market: 'CN_A',
        note: 'Unwired session repository check'
      },
      { callerAuthOk: true }
    )
    expect(unwiredRes.ok).toBe(true)
    if (unwiredRes.ok) {
      expect((unwiredRes.data as Record<string, unknown>).available).toBe(false)
      expect((unwiredRes.data as Record<string, unknown>).undoEntryId).toBeUndefined()
    }
    expect(h.undoJournal.listEntries({ includeUndone: true })).toHaveLength(0)
    expect(h.uiBridge.getTakeoverState().lastUndoEntryId).toBeNull()

    // 3. [R4-P2-1] Failed undo_last_agent_action (empty journal) MUST reset takeoverState.active back to false
    const failedUndo = await h.mcp.handleToolCall('undo_last_agent_action', {}, { callerAuthOk: true })
    expect(failedUndo.ok).toBe(false)
    expect(h.uiBridge.getTakeoverState().active).toBe(false)
    expect(h.uiBridge.getTakeoverState().currentTaskEn).toBeNull()
  })
})
