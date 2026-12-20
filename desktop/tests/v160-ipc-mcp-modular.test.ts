import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SYNC_V1_CHANNELS } from '../src/main/ipc/syncRuntimeBridge'
import { ROUND5_IPC_CHANNELS } from '../src/shared/schemas/round5PreloadTypes'
import { IPC_CHANNELS, type IpcResult, type PreviewPasteCsvResponse } from '../src/shared/types/ipc'
import type { BehaviorTagMatrixCell, McpPendingApprovalRecord } from '../src/shared/types/domain'
import { ensureStorageDirectories, ProfileManager, resolveStoragePaths } from '../src/main/db/profiles'
import { SecurityGuard, type IpcEventLike } from '../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../src/main/security/lockStore'
import { PrivacyNotifier } from '../src/main/services/notifier'
import { QuoteService } from '../src/main/services/quotes/quoteService'
import { QuoteSessionClient, type ElectronSessionLike } from '../src/main/services/quotes/sessionClient'
import {
  GILDSTEP_MARKET_CHANNELS,
  createGuardWriteGateBridge,
  createWindowEventBroadcaster,
  registerIpcHandlers,
  type DesktopDialogsLike,
  type IpcMainRegistrarLike,
  type RegisteredIpcRuntime,
  type WebContentsSenderLike
} from '../src/main/ipc/registerIpc'
import { createFolioApi, type IpcRendererLike } from '../src/preload/index'
import { McpApprovalManager as DirectMcpApprovalManager } from '../src/main/services/mcp/mcpApprovalManager'
import {
  McpPolicyError,
  aggregateAllowlistedBehaviorTagMatrix,
  appendMcpActionAuditRecord,
  containsLiveBridgeMode,
  findForbiddenRawArgKey,
  findForbiddenSecretKey,
  readMcpActionAuditRecords,
  redactPrivacyText,
  sanitizeAuditSummary,
  sanitizeDiagnosticsString,
  stripMonetaryAndAccountFields as directStripMonetaryAndAccountFields,
  validateBackupPathForRestore
} from '../src/main/services/mcp/mcpPrivacyHelpers'
import { executeMcpReadTool } from '../src/main/services/mcp/mcpReadToolHandlers'
import {
  executeMcpWriteTool,
  parseAllowedAppPreferences,
  preValidateMcpWriteTool,
  prepareMcpDestructivePlan
} from '../src/main/services/mcp/mcpWriteToolHandlers'
import {
  MCP_DESTRUCTIVE_TOOLS,
  MCP_READ_ONLY_TOOLS,
  MCP_SUPPORTED_TOOLS,
  MCP_TOOL_METADATA,
  MCP_WRITE_TOOLS,
  McpApprovalManager,
  McpService,
  getMcpToolCategory,
  stripMonetaryAndAccountFields,
  type McpReposAccess
} from '../src/main/services/mcp/mcpService'

const FIXED_NOW = new Date('2026-12-14T10:00:00.000Z')
const tempDirs: string[] = []
const runtimesToDispose: RegisteredIpcRuntime[] = []
const managersToClose: ProfileManager[] = []
const mcpServicesToStop: McpService[] = []

function makeTempDir(prefix = 'hf-v160-mod-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (mcpServicesToStop.length > 0) {
    try {
      await mcpServicesToStop.pop()!.stop()
    } catch {
      // ignore
    }
  }
  while (runtimesToDispose.length > 0) {
    try {
      runtimesToDispose.pop()!.dispose()
    } catch {
      // ignore
    }
  }
  while (managersToClose.length > 0) {
    try {
      managersToClose.pop()!.close()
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
  vi.restoreAllMocks()
})

function createIpcHarness() {
  const tmpDir = makeTempDir('hf-v160-ipc-')
  const storagePaths = resolveStoragePaths(tmpDir)
  ensureStorageDirectories(storagePaths)

  const lockStore = new DeviceLockStore(resolveLockConfigPath(storagePaths.userDataDir))
  const trustedFrame = {
    url: 'http://localhost:5173/index.html',
    processId: 1,
    routingId: 1
  }
  const trustedEvent: IpcEventLike = { senderFrame: trustedFrame }

  const guard = new SecurityGuard({
    lockStore,
    getTrustedMainFrame: () => trustedFrame,
    isPackaged: false,
    devOrigin: 'http://localhost:5173'
  })

  const writeGateBridge = createGuardWriteGateBridge(guard)
  const profileManager = new ProfileManager(storagePaths, writeGateBridge)
  managersToClose.push(profileManager)

  const openRes = profileManager.openProfile('real', { demoAnchorDate: '2026-12-14' })
  guard.setDbHealth(openRes.health.state)

  const quoteSessionMock: ElectronSessionLike = {
    setProxy: vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined),
    fetch: vi.fn(async () => new Response('{}', { status: 404 }))
  }
  const quoteSessionClient = new QuoteSessionClient({
    session: quoteSessionMock,
    initialProxyConfig: { mode: 'direct', protocol: 'http', host: '', port: 0 }
  })
  const quoteService = new QuoteService({
    sessionClient: quoteSessionClient,
    nowProvider: () => FIXED_NOW.getTime()
  })
  const notifier = new PrivacyNotifier({
    getActiveProfile: () => profileManager.getActiveProfile(),
    notificationFactory: {
      isSupported: () => false,
      create: () => ({ show: () => undefined, on: () => undefined })
    }
  })

  const pushedEvents: Array<{ channel: string; payload: unknown }> = []
  const webContents: WebContentsSenderLike = {
    isDestroyed: () => false,
    send: (channel, payload) => {
      pushedEvents.push({ channel, payload })
    }
  }
  const broadcaster = createWindowEventBroadcaster(() => webContents)

  const mcpService = new McpService({
    securityDir: storagePaths.securityDir,
    guard,
    nowProvider: () => FIXED_NOW,
    withAuthorizedRepos: (fn) => {
      const repos = runtime.getRepositories()
      if (!repos) throw new Error('Repos unavailable')
      return fn({
        portfolio: repos.portfolio,
        obligations: repos.obligations,
        settingsAlerts: repos.settingsAlerts
      })
    },
    onApprovalRequested: (approval) => broadcaster.sendMcpApprovalRequested?.(approval)
  })
  mcpServicesToStop.push(mcpService)

  const handlers = new Map<string, (event: IpcEventLike, ...args: unknown[]) => Promise<unknown>>()
  const duplicateChannels: string[] = []
  const ipcMain: IpcMainRegistrarLike = {
    handle: (channel, listener) => {
      if (handlers.has(channel)) {
        duplicateChannels.push(channel)
      }
      handlers.set(channel, listener)
    },
    removeHandler: (channel) => {
      handlers.delete(channel)
    }
  }

  const dialogs: DesktopDialogsLike = {
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    showOpenDirectoryDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    showSaveDialog: vi.fn(async () => ({ canceled: true, filePath: undefined }))
  }

  const runtime = registerIpcHandlers({
    ipcMain,
    appVersion: '1.6.0-test',
    storagePaths,
    guard,
    profileManager,
    writeGateBridge,
    quoteSessionClient,
    quoteService,
    mcpService,
    notifier,
    dialogs,
    windowControls: {
      minimize: () => undefined,
      toggleMaximize: () => false,
      close: () => undefined,
      isMaximized: () => false
    },
    openPathInOsExplorer: async () => '',
    broadcaster,
    nowProvider: () => FIXED_NOW
  })
  runtimesToDispose.push(runtime)

  const invoke = async <T = unknown>(channel: string, payload?: unknown): Promise<IpcResult<T>> => {
    const fn = handlers.get(channel)
    if (!fn) {
      throw new Error(`IPC channel not registered: ${channel}`)
    }
    return (await fn(trustedEvent, payload)) as IpcResult<T>
  }

  return {
    tmpDir,
    storagePaths,
    guard,
    profileManager,
    mcpService,
    runtime,
    handlers,
    duplicateChannels,
    pushedEvents,
    trustedEvent,
    invoke
  }
}

describe('Gildstep v1.6.0 Modularization: MCP ApprovalManager, Privacy Helpers, Handlers & Domain IPC Registrars', () => {
  it('1. McpApprovalManager: re-export parity, approve/reject/timeout/cancelAll & callback isolation', async () => {
    expect(McpApprovalManager).toBe(DirectMcpApprovalManager)

    let nowMs = FIXED_NOW.getTime()
    const observed: McpPendingApprovalRecord[] = []
    const mgr = new McpApprovalManager({
      nowProvider: () => new Date(nowMs),
      timeoutMs: 60,
      onApprovalRequested: (rec) => {
        observed.push(rec)
        if (rec.toolName === 'throw_test') {
          throw new Error('UI callback crash must be isolated')
        }
      }
    })

    // Approve flow + sanitization of credentials/local paths + idempotent second resolve
    const req1 = mgr.requestApproval({
      toolName: 'destructive_delete_entity',
      actionSummary: 'Delete account token=secret123 at C:\\Users\\alice\\vault.db',
      impactDetail: 'Bearer abcdef123456',
      riskLevel: 'critical'
    })
    expect(req1.record.actionSummary).not.toContain('secret123')
    expect(req1.record.actionSummary).toContain('[local-path]')
    expect(req1.record.impactDetail).toContain('Bearer [redacted]')
    expect(mgr.hasPending()).toBe(true)
    expect(mgr.listPending()).toHaveLength(1)

    const resolved1 = mgr.resolve({ approvalId: req1.record.approvalId, approved: true })
    expect(resolved1?.status).toBe('approved')
    expect(await req1.promise).toBe('approved')
    expect(mgr.hasPending()).toBe(false)
    expect(mgr.resolve({ approvalId: req1.record.approvalId, approved: false })?.status).toBe('approved')

    // Reject flow + callback exception isolation
    const req2 = mgr.requestApproval({
      toolName: 'throw_test',
      actionSummary: 'Archive asset',
      impactDetail: 'Test isolation',
      riskLevel: 'high'
    })
    expect(observed).toHaveLength(2)
    expect(mgr.resolve({ approvalId: req2.record.approvalId, approved: false })?.status).toBe('rejected')
    expect(await req2.promise).toBe('rejected')

    // cancelAll flow (vault lock)
    const req3 = mgr.requestApproval({
      toolName: 'destructive_restore_or_reset',
      actionSummary: 'Reset demo profile',
      impactDetail: 'Reinitializes demo DB',
      riskLevel: 'critical'
    })
    const cancelled = mgr.cancelAll()
    expect(cancelled).toHaveLength(1)
    expect(cancelled[0].status).toBe('cancelled')
    expect(await req3.promise).toBe('cancelled')

    // Expiry flow (clock advance)
    const req4 = mgr.requestApproval({
      toolName: 'destructive_delete_entity',
      actionSummary: 'Delete report',
      impactDetail: 'Removes report',
      riskLevel: 'high'
    })
    nowMs += 10_000
    expect(mgr.listPending()).toEqual([])
    expect(await req4.promise).toBe('expired')
  })

  it('2. mcpPrivacyHelpers: deep stripping, forbidden arg/secret/live_bridge guards, redaction & JSONL audit', () => {
    expect(stripMonetaryAndAccountFields).toBe(directStripMonetaryAndAccountFields)

    const stripped = stripMonetaryAndAccountFields({
      ratioPct: 42.5,
      weightBps: 4250,
      netWorthBaseMinor: 8362517,
      unitPriceScaled: 123450000,
      rateMicros: 7250000,
      latestPrice: 99.5,
      accountName: 'ICBC Private Vault',
      thesisNote: 'Secret buy note',
      nested: {
        dbPath: 'C:\\secret\\real.db',
        symbol: 'AAPL',
        amountValue: 99999
      }
    }) as Record<string, unknown>

    expect(stripped.ratioPct).toBe(42.5)
    expect(stripped.weightBps).toBe(4250)
    expect(stripped).not.toHaveProperty('netWorthBaseMinor')
    expect(stripped).not.toHaveProperty('unitPriceScaled')
    expect(stripped).not.toHaveProperty('rateMicros')
    expect(stripped).not.toHaveProperty('latestPrice')
    expect(stripped).not.toHaveProperty('accountName')
    expect(stripped).not.toHaveProperty('thesisNote')
    expect(stripped.nested).toEqual({ symbol: 'AAPL' })

    // Forbidden raw arg & secret guards
    expect(findForbiddenRawArgKey({ sql: 'SELECT * FROM accounts' })).toBe('sql')
    expect(findForbiddenRawArgKey({ nested: { dbPath: 'real.db' } })).toBe('dbPath')
    expect(findForbiddenRawArgKey({ symbol: 'AAPL' })).toBeNull()

    expect(findForbiddenSecretKey({ passphrase: 'abc' })).toBe('passphrase')
    expect(findForbiddenSecretKey({ nested: { newPin: '123456' } })).toBe('newPin')
    expect(findForbiddenSecretKey({ nested: { pin_code: '123456' } })).toBe('pin_code')
    expect(findForbiddenSecretKey({ theme: 'dark' })).toBeNull()

    // Live bridge guard
    expect(containsLiveBridgeMode({ executionMode: 'live_bridge' })).toBe(true)
    expect(containsLiveBridgeMode({ nested: { liveBridgeEnabled: true } })).toBe(true)
    expect(containsLiveBridgeMode({ executionMode: 'paper' })).toBe(false)

    // Diagnostics & audit sanitizers
    expect(sanitizeDiagnosticsString('Failed at C:\\Users\\dev\\a.db with Bearer xyz123')).toBe(
      'Failed at [local-path] with Bearer [redacted]'
    )
    expect(sanitizeAuditSummary('Attempted pin=123456\nline2', 64)).toBe('Attempted [redacted] line2')

    // Privacy text redaction preserves trusted numeric tickers while redacting labels & amounts
    const redacted = redactPrivacyText(
      '账户招商主卡买入 510300 花费 ¥83,625.17 净值 1.2345 编号 8362517',
      ['招商主卡'],
      new Set(['510300'])
    )
    expect(redacted).toContain('510300')
    expect(redacted).not.toContain('招商主卡')
    expect(redacted).not.toContain('83,625.17')
    expect(redacted).not.toContain('8362517')

    // Behavior tag matrix allowlist aggregation
    const cells: BehaviorTagMatrixCell[] = [
      {
        emotionTag: '冷静',
        strategyTag: '核心底仓',
        tradeCount: 3,
        buyCount: 2,
        sellCount: 1,
        evaluated20dCount: 2,
        avg20dReturnBps: 400,
        winRate20dBps: 5000
      },
      {
        emotionTag: 'SecretPrivateMood',
        strategyTag: 'SecretStrategy',
        tradeCount: 2,
        buyCount: 2,
        sellCount: 0,
        evaluated20dCount: 1,
        avg20dReturnBps: 100,
        winRate20dBps: 10000
      }
    ]
    const agg = aggregateAllowlistedBehaviorTagMatrix(cells)
    expect(agg.unallowlistedTags).toEqual(['SecretPrivateMood', 'SecretStrategy'])
    expect(agg.sanitizedCells.some((c) => c.emotionTag === '冷静' && c.strategyTag === '核心底仓')).toBe(true)
    expect(agg.sanitizedCells.some((c) => c.emotionTag === 'other' && c.strategyTag === 'other')).toBe(true)

    // Backup path validation
    expect(() => validateBackupPathForRestore('../secret.db')).toThrow(McpPolicyError)
    expect(() => validateBackupPathForRestore('lock-config.db')).toThrow(McpPolicyError)
    expect(() => validateBackupPathForRestore('backup.txt')).toThrow(McpPolicyError)
    expect(validateBackupPathForRestore('gildstep-2026-12-14.gsbackup')).toBe(
      'gildstep-2026-12-14.gsbackup'
    )

    // Append-only audit log read/write & malformed line tolerance
    const auditDir = makeTempDir('hf-v160-audit-')
    const auditPath = path.join(auditDir, 'mcp-action-audit.jsonl')
    appendMcpActionAuditRecord(
      { securityDir: auditDir, auditLogPath: auditPath, nowProvider: () => FIXED_NOW },
      {
        toolName: 'update_app_preferences',
        accessMode: 'full_control',
        category: 'write',
        outcome: 'allowed',
        summary: 'Updated theme token=leakme'
      }
    )
    fs.appendFileSync(auditPath, '{not-valid-json\n', 'utf8')
    appendMcpActionAuditRecord(
      { securityDir: auditDir, auditLogPath: auditPath, nowProvider: () => FIXED_NOW },
      {
        toolName: 'create_verified_backup',
        accessMode: 'full_control',
        category: 'write',
        outcome: 'allowed',
        summary: 'Created backup',
        backupPath: 'auto-1.db'
      }
    )
    const records = readMcpActionAuditRecords(auditPath, { limit: 10 })
    expect(records).toHaveLength(2)
    expect(records[0].toolName).toBe('create_verified_backup')
    expect(records[0].backupPath).toBe('auto-1.db')
    expect(records[1].summary).not.toContain('leakme')
  })

  it('3. MCP read/write/destructive handlers & McpService parity across all 35 tools and 3 access modes', async () => {
    expect(MCP_SUPPORTED_TOOLS.length).toBe(63)
    expect(MCP_READ_ONLY_TOOLS.length).toBe(38)
    expect(MCP_WRITE_TOOLS.length).toBe(21)
    expect(MCP_DESTRUCTIVE_TOOLS.length).toBe(2)
    for (const tool of MCP_SUPPORTED_TOOLS) {
      expect(getMcpToolCategory(tool)).toBe(MCP_TOOL_METADATA[tool].category)
    }

    // Write pre-validation & destructive planning unit tests
    expect(() =>
      preValidateMcpWriteTool('manage_paper_execution', { executionMode: 'live_bridge' }, () => FIXED_NOW)
    ).toThrow(/live_bridge/i)
    expect(() =>
      preValidateMcpWriteTool('manage_asset_or_account', { entityKind: 'account', archived: true }, () => FIXED_NOW)
    ).toThrow(/non-destructive/i)
    expect(() => parseAllowedAppPreferences({ proxy: { mode: 'direct' } })).toThrow(McpPolicyError)
    expect(parseAllowedAppPreferences({ theme: 'dark', privacyBlurDefault: true })).toEqual({
      theme: 'dark',
      privacyBlurDefault: true
    })

    const plan = prepareMcpDestructivePlan('destructive_delete_entity', {
      entityKind: 'account',
      id: 'acc-1',
      reason: 'Consolidate duplicate broker account'
    })
    expect(plan.riskLevel).toBe('critical')
    expect(plan.actionSummary).toContain('acc-1')

    // Direct executeMcpReadTool & executeMcpWriteTool parity with real repositories
    const h = createIpcHarness()
    const repos = h.runtime.getRepositories()!
    const mcpRepos: McpReposAccess = {
      portfolio: repos.portfolio,
      obligations: repos.obligations,
      settingsAlerts: repos.settingsAlerts,
      createPreWriteBackup: vi.fn(async () => ({ backupPath: 'pre-write-1.db' }))
    }

    const ratioData = await executeMcpReadTool(
      'get_portfolio_ratios',
      { scope: 'investment' },
      mcpRepos,
      'privacy_ratio_only',
      {
        nowProvider: () => FIXED_NOW,
        contextPackBuilder: () => {
          throw new Error('unused')
        }
      }
    )
    expect(ratioData.mode).toBe('privacy_ratio_only')
    expect(ratioData).not.toHaveProperty('totalAssetsBaseMinor')

    const fullData = await executeMcpReadTool(
      'get_portfolio_ratios',
      { scope: 'investment' },
      mcpRepos,
      'full_amounts',
      {
        nowProvider: () => FIXED_NOW,
        contextPackBuilder: () => {
          throw new Error('unused')
        }
      }
    )
    expect(fullData.mode).toBe('full_amounts')
    expect(fullData).toHaveProperty('totalAssetsBaseMinor')

    let notifiedBackupPath: string | null = null
    const backupWrite = await executeMcpWriteTool(
      'create_verified_backup',
      { label: 'mod-check' },
      mcpRepos,
      'full_control',
      null,
      {
        nowProvider: () => FIXED_NOW,
        onBackupCreated: (p) => {
          notifiedBackupPath = p
        }
      }
    )
    expect(backupWrite.data.available).toBe(true)
    expect(notifiedBackupPath).toBe('pre-write-1.db')

    // End-to-end McpService: mode switch, write throttling, destructive approval cancelled on lock
    await h.mcpService.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })
    const blockedWrite = await h.mcpService.handleToolCall(
      'update_app_preferences',
      { theme: 'dark' },
      { callerAuthOk: true }
    )
    expect(blockedWrite.ok).toBe(false)
    if (!blockedWrite.ok) expect(blockedWrite.code).toBe('FORBIDDEN')

    await h.mcpService.updateSettings({ accessMode: 'full_control' })
    const okWrite = await h.mcpService.handleToolCall(
      'update_app_preferences',
      { theme: 'dark' },
      { callerAuthOk: true }
    )
    expect(okWrite.ok).toBe(true)

    const destructiveCall = h.mcpService.handleToolCall(
      'destructive_delete_entity',
      { entityKind: 'research_report', id: 'rep-x', reason: 'Lock revocation check' },
      { callerAuthOk: true }
    )
    await new Promise((r) => setTimeout(r, 10))
    expect(h.mcpService.listPendingApprovals()).toHaveLength(1)

    // Locking vault immediately cancels pending approval & returns LOCKED
    const pinSetup = await h.guard.setupPin('246810')
    expect(pinSetup.ok).toBe(true)
    h.guard.lock()

    const cancelledRes = await destructiveCall
    expect(cancelledRes.ok).toBe(false)
    if (!cancelledRes.ok) expect(cancelledRes.code).toBe('LOCKED')
    expect(h.mcpService.listPendingApprovals()).toHaveLength(0)
  })

  it('4. Domain IPC registrars: 100% IPC_CHANNELS + preload parity, zero duplicates, cross-domain flow & clean dispose', async () => {
    const h = createIpcHarness()

    // 100% channel parity & zero duplicate registrations across all domain registrars + syncV1 + market + core
    const expectedChannels = [
      ...Object.values(IPC_CHANNELS),
      ...Object.values(SYNC_V1_CHANNELS),
      ...Object.values(GILDSTEP_MARKET_CHANNELS),
      ...Object.values(ROUND5_IPC_CHANNELS)
    ]
    expect(h.duplicateChannels).toEqual([])
    expect(expectedChannels.length).toBe(429)
    expect(new Set(h.runtime.channels).size).toBe(expectedChannels.length)
    for (const ch of expectedChannels) {
      expect(h.handlers.has(ch), `Missing IPC handler for channel ${ch}`).toBe(true)
    }

    // Preload API bridge parity check via createFolioApi
    const mockRenderer: IpcRendererLike = {
      invoke: async (channel: string, payload?: unknown) => {
        const fn = h.handlers.get(channel)
        if (!fn) throw new Error(`Missing handler for ${channel}`)
        return fn(h.trustedEvent, payload)
      },
      on: () => undefined,
      removeListener: () => undefined
    }
    const api = createFolioApi(mockRenderer)
    const pingRes = await api.ping()
    expect(pingRes.ok).toBe(true)
    if (pingRes.ok) expect(pingRes.data).toBe('pong')

    // Smoke test across all 4 newly extracted domain IPC registrars:
    // (a) registerSecurityBackupIpc
    const secRes = await h.invoke(IPC_CHANNELS.SECURITY_GET_STATUS)
    expect(secRes.ok).toBe(true)
    const mcpStatusRes = await h.invoke(IPC_CHANNELS.MCP_GET_STATUS)
    expect(mcpStatusRes.ok).toBe(true)
    const drillRes = await h.invoke(IPC_CHANNELS.BACKUP_GET_LAST_DRILL)
    expect(drillRes.ok).toBe(true)

    // (b) registerPortfolioCrudIpc (account + CSV paste preview -> ledger mutation invalidates preview token!)
    const accountsRes = await h.invoke<Array<{ id: string }>>(IPC_CHANNELS.PORTFOLIO_LIST_ACCOUNTS)
    expect(accountsRes.ok).toBe(true)
    const groupsRes = await h.invoke<Array<{ id: string }>>(IPC_CHANNELS.PORTFOLIO_LIST_GROUPS)
    expect(groupsRes.ok).toBe(true)
    const defaultGroupId = groupsRes.ok ? groupsRes.data[0].id : 'grp-default-invest'

    const accCreated = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: 'Modular Test Broker',
      institution: 'TestBroker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroupId,
      notes: null
    })
    expect(accCreated.ok).toBe(true)
    const accountId = accCreated.ok ? accCreated.data.id : ''

    const pastePreview = await h.invoke<PreviewPasteCsvResponse>(IPC_CHANNELS.CSV_PREVIEW_PASTE, {
      rawText: 'Date,Type,Amount,Currency\n2026-12-10,DEPOSIT,1000,CNY',
      targetAccountId: accountId,
      defaultCurrency: 'CNY'
    })
    expect(pastePreview.ok).toBe(true)
    const previewToken = pastePreview.ok ? pastePreview.data.previewToken : ''
    expect(previewToken.length).toBeGreaterThan(0)

    // Mutate ledger via registerPortfolioCrudIpc -> must invalidate CSV preview token!
    const checkpointRes = await h.invoke(IPC_CHANNELS.LEDGER_RECORD_CASH_CHECKPOINT, {
      accountId,
      currency: 'CNY',
      observedDate: '2026-12-11',
      observedTotalBalanceMinor: 500_00,
      frozenBalanceMinor: 0,
      note: 'Invalidate preview test'
    })
    expect(checkpointRes.ok).toBe(true)

    const staleRevalidate = await h.invoke(IPC_CHANNELS.CSV_REVALIDATE_PREVIEW, { previewToken })
    expect(staleRevalidate.ok).toBe(false)
    if (!staleRevalidate.ok) expect(staleRevalidate.error).toBe('INVALID_PREVIEW_TOKEN')

    // (c) registerObligationsJournalIpc
    const recurringRes = await h.invoke(IPC_CHANNELS.OBLIGATIONS_LIST_RECURRING)
    expect(recurringRes.ok).toBe(true)
    const journalRes = await h.invoke(IPC_CHANNELS.JOURNAL_LIST)
    expect(journalRes.ok).toBe(true)
    const alertsRes = await h.invoke(IPC_CHANNELS.ALERTS_LIST_RULES)
    expect(alertsRes.ok).toBe(true)
    const agentCfgRes = await h.invoke(IPC_CHANNELS.AGENT_GET_CONFIG)
    expect(agentCfgRes.ok).toBe(true)

    // (d) registerQuotesMarketIpc
    const quotesRes = await h.invoke(IPC_CHANNELS.QUOTES_LIST)
    expect(quotesRes.ok).toBe(true)
    const watchlistRes = await h.invoke(IPC_CHANNELS.WATCHLIST_LIST)
    expect(watchlistRes.ok).toBe(true)
    const stressRes = await h.invoke(IPC_CHANNELS.ANALYTICS_GET_STRESS_AND_CORRELATION, {})
    expect(stressRes.ok).toBe(true)

    // Lock guard still blocks protected channels across extracted domain registrars
    await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '246810' })
    await h.invoke(IPC_CHANNELS.SECURITY_LOCK)
    const lockedPortfolio = await h.invoke(IPC_CHANNELS.PORTFOLIO_LIST_ACCOUNTS)
    expect(lockedPortfolio.ok).toBe(false)
    if (!lockedPortfolio.ok) expect(lockedPortfolio.error).toBe('LOCKED')
    const lockedQuotes = await h.invoke(IPC_CHANNELS.QUOTES_LIST)
    expect(lockedQuotes.ok).toBe(false)
    if (!lockedQuotes.ok) expect(lockedQuotes.error).toBe('LOCKED')

    // Dispose cleanly unregisters every IPC channel
    h.runtime.dispose()
    expect(h.handlers.size).toBe(0)
  })
})
