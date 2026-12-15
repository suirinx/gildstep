import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { SpawnOptions } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  IPC_CHANNELS,
  type IpcResult
} from '../../src/shared/types/ipc'
import type {
  AppUpdateInstallResult,
  AppUpdateStateSnapshot,
  AutoExecutionStateSnapshot,
  BindLocalAgentCliResult,
  EvaluateAutoRulesResult,
  ExecutionOrderRecord,
  GithubUpdateCheckResult,
  OcrWatchlistBatchImportResult,
  PortfolioSummary,
  ProfileId,
  SymbolFollowUpResult
} from '../../src/shared/types/domain'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { ensureStorageDirectories, ProfileManager, resolveStoragePaths } from '../../src/main/db/profiles'
import { resolvePaperTradingDbPath } from '../../src/main/db/paperTradingDb'
import { SecurityGuard, type IpcEventLike } from '../../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import { QuoteService } from '../../src/main/services/quotes/quoteService'
import { QuoteSessionClient, type ElectronSessionLike } from '../../src/main/services/quotes/sessionClient'
import { PrivacyNotifier } from '../../src/main/services/notifier'
import { createAppUpdaterService } from '../../src/main/services/appUpdaterService'
import { createLocalAgentService, type SpawnLike } from '../../src/main/services/agent/localAgentService'
import { DecisionWorkbenchService } from '../../src/main/services/decision/decisionWorkbenchService'
import { McpService, type McpReposAccess } from '../../src/main/services/mcp/mcpService'
import {
  createGuardWriteGateBridge,
  registerIpcHandlers,
  type IpcMainRegistrarLike,
  type RegisteredIpcRuntime,
  type RendererEventBroadcaster
} from '../../src/main/ipc/registerIpc'

const FIXED_NOW = new Date('2026-12-14T06:00:00.000Z')
const tempDirs: string[] = []
const runtimesToDispose: RegisteredIpcRuntime[] = []
const managersToClose: ProfileManager[] = []
const mcpsToStop: McpService[] = []

function makeTempDir(prefix = 'hf-v101-int-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (mcpsToStop.length > 0) {
    await mcpsToStop.pop()!.stop()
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
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
    } catch {
      // ignore
    }
  }
  vi.restoreAllMocks()
})

interface IntegrationHarnessOptions {
  initialProfile?: ProfileId
  corruptRealPaperDb?: boolean
  proxyFail?: boolean
  fetchHandler?: (url: string) => Promise<Response> | Response
  mockUpdateCheck?: (input?: { force?: boolean }) => Promise<GithubUpdateCheckResult>
  mockUpdaterFetchAsset?: (url: string) => Promise<Buffer>
  mockCliExec?: (cmd: string, args: string[]) => Promise<{ exitCode: number; stdout: string; stderr: string }>
}

async function createIntegrationHarness(options: IntegrationHarnessOptions = {}) {
  const tmpDir = makeTempDir()
  const storagePaths = resolveStoragePaths(tmpDir)
  ensureStorageDirectories(storagePaths)

  if (options.corruptRealPaperDb) {
    const corruptPath = resolvePaperTradingDbPath(storagePaths.userDataDir, 'real')
    fs.mkdirSync(path.dirname(corruptPath), { recursive: true })
    fs.writeFileSync(corruptPath, Buffer.from('NOT-A-VALID-SQLITE-DATABASE-BYTES-00000000'))
  }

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

  const initialProfile: ProfileId = options.initialProfile ?? 'real'
  const openRes = profileManager.openProfile(initialProfile, { demoAnchorDate: '2026-12-14' })
  guard.setDbHealth(openRes.health.state)

  const mockSession: ElectronSessionLike = {
    setProxy: vi.fn(async () => {
      if (options.proxyFail) {
        throw new Error('Mock proxy apply failure')
      }
    }),
    closeAllConnections: vi.fn(async () => undefined),
    fetch: vi.fn(async (url: string) => {
      if (options.fetchHandler) {
        return options.fetchHandler(url)
      }
      return new Response('{}', { status: 404 })
    })
  }

  const quoteSessionClient = new QuoteSessionClient({
    session: mockSession,
    initialProxyConfig: options.proxyFail
      ? { mode: 'custom', protocol: 'http', host: '', port: 0 }
      : { mode: 'direct', protocol: 'http', host: '', port: 0 }
  })
  if (options.proxyFail) {
    // Force quoteSessionClient.isProxyReady() === false
    await quoteSessionClient
      .applyProxyConfig({ mode: 'custom', protocol: 'http', host: '', port: 0 })
      .catch(() => undefined)
  }

  const quoteService = new QuoteService({
    sessionClient: quoteSessionClient,
    nowProvider: () => FIXED_NOW.getTime()
  })

  const notifier = new PrivacyNotifier({
    getActiveProfile: () => profileManager.getActiveProfile(),
    notificationFactory: {
      isSupported: () => false,
      create: () => ({ show: vi.fn() })
    }
  })

  const broadcaster: RendererEventBroadcaster = {
    sendLockStateChanged: vi.fn(),
    sendDbHealthChanged: vi.fn(),
    sendQuotesUpdated: vi.fn(),
    sendAlertTriggered: vi.fn(),
    sendPrivacyBlurChanged: vi.fn()
  }

  const handlers = new Map<
    string,
    (event: IpcEventLike, payload?: unknown, clientContext?: unknown) => Promise<IpcResult<unknown>>
  >()
  const ipcMain: IpcMainRegistrarLike = {
    handle: (channel, listener) => {
      handlers.set(
        channel,
        listener as (
          event: IpcEventLike,
          payload?: unknown,
          clientContext?: unknown
        ) => Promise<IpcResult<unknown>>
      )
    },
    removeHandler: (channel) => {
      handlers.delete(channel)
    }
  }

  const spawnedInstallers: Array<{ exePath: string; args: string[] }> = []
  let quitRequested = false
  let preUpgradeBackupCalled = false

  const appUpdaterService = options.mockUpdateCheck
    ? createAppUpdaterService({
        securityDir: storagePaths.securityDir,
        updatesDir: path.join(storagePaths.userDataDir, 'updates'),
        isPortableRuntime: () => false,
        checkForUpdate: options.mockUpdateCheck,
        fetchAsset: options.mockUpdaterFetchAsset
          ? async (url) => options.mockUpdaterFetchAsset!(url)
          : undefined,
        createPreUpgradeBackup: async () => {
          preUpgradeBackupCalled = true
          return path.join(storagePaths.autoBackupsDir, 'pre-upgrade.db')
        },
        spawnInstaller: (exePath, args) => {
          spawnedInstallers.push({ exePath, args })
        },
        requestQuit: () => {
          quitRequested = true
        },
        now: () => FIXED_NOW
      })
    : undefined

  const localAgentService = options.mockCliExec
    ? (() => {
        const trustedBinDir = path.join(tmpDir, 'trusted-bin')
        fs.mkdirSync(trustedBinDir, { recursive: true })
        const claudeName = process.platform === 'win32' ? 'claude.exe' : 'claude'
        fs.writeFileSync(path.join(trustedBinDir, claudeName), 'fake-binary', 'utf8')

        const spawnImpl: SpawnLike = ((
          cmd: string,
          args: readonly string[] = [],
          _opts: SpawnOptions = {}
        ) => {
          const child = new EventEmitter() as EventEmitter & {
            stdin: PassThrough
            stdout: PassThrough
            stderr: PassThrough
            pid: number
            exitCode: number | null
            killed: boolean
            kill: () => boolean
          }
          child.stdin = new PassThrough()
          child.stdout = new PassThrough()
          child.stderr = new PassThrough()
          child.pid = 71001
          child.exitCode = null
          child.killed = false
          child.kill = () => {
            child.killed = true
            return true
          }
          void Promise.resolve(options.mockCliExec!(cmd, [...args])).then((res) => {
            if (res.stdout) child.stdout.write(res.stdout)
            if (res.stderr) child.stderr.write(res.stderr)
            child.exitCode = res.exitCode
            child.stdout.end()
            child.stderr.end()
            child.emit('close', res.exitCode, null)
          })
          return child
        }) as unknown as SpawnLike

        return createLocalAgentService({
          securityDir: storagePaths.securityDir,
          now: () => FIXED_NOW,
          env: {
            PATH: trustedBinDir,
            ...(process.platform === 'win32' ? { PATHEXT: '.EXE;.CMD;.BAT' } : {})
          },
          spawnImpl,
          buildPrompt: async () => {
            throw new Error('not used in test')
          },
          persistResult: () => {
            throw new Error('not used in test')
          }
        })
      })()
    : undefined

  const runtime = registerIpcHandlers({
    ipcMain,
    appVersion: '1.0.1',
    storagePaths,
    guard,
    profileManager,
    writeGateBridge,
    quoteSessionClient,
    quoteService,
    appUpdaterService,
    localAgentService,
    notifier,
    dialogs: {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true })
    },
    windowControls: {
      minimize: vi.fn(),
      toggleMaximize: () => false,
      close: vi.fn(),
      isMaximized: () => false
    },
    openPathInOsExplorer: async () => '',
    broadcaster,
    nowProvider: () => FIXED_NOW
  })
  runtimesToDispose.push(runtime)

  const invoke = async <T = unknown>(
    channel: string,
    payload?: unknown,
    clientContext?: { expectedProfile?: ProfileId; expectedGeneration?: number }
  ): Promise<IpcResult<T>> => {
    const handler = handlers.get(channel)
    if (!handler) throw new Error(`IPC channel not registered: ${channel}`)
    return (await handler(trustedEvent, payload, clientContext)) as IpcResult<T>
  }

  return {
    tmpDir,
    storagePaths,
    guard,
    profileManager,
    runtime,
    invoke,
    spawnedInstallers,
    getQuitRequested: () => quitRequested,
    getPreUpgradeBackupCalled: () => preUpgradeBackupCalled
  }
}

describe('Gildstep v1.0.1 End-to-End Integration & P1 Security Hardening', () => {
  it('[P1-07] opens PaperTradingDb lazily per profile so corrupted paper-execution.db never crashes startup or impairs personal ledger', async () => {
    const h = await createIntegrationHarness({
      initialProfile: 'real',
      corruptRealPaperDb: true
    })

    // Personal ledger IPCs remain 100% healthy even though paper-execution.db is corrupted!
    const overviewRes = await h.invoke<PortfolioSummary>(IPC_CHANNELS.PORTFOLIO_GET_OVERVIEW, {
      scope: 'net_worth'
    })
    expect(overviewRes.ok).toBe(true)

    const accountsRes = await h.invoke<unknown[]>(IPC_CHANNELS.PORTFOLIO_LIST_ACCOUNTS)
    expect(accountsRes.ok).toBe(true)

    // Invoking an execution IPC surfaces a clean IO_ERROR without crashing the process
    const execRes = await h.invoke<AutoExecutionStateSnapshot>(IPC_CHANNELS.EXECUTION_GET_STATE)
    expect(execRes.ok).toBe(false)
    if (!execRes.ok) {
      expect(execRes.error).toBe('IO_ERROR')
    }
  })

  it('[P0-03 & Scheme A & P1-01] isolates demo vs real execution DBs, blocks live dispatch on Scheme A, and blocks offline cached sentiment triggers', async () => {
    const h = await createIntegrationHarness({ initialProfile: 'real' })

    // 1. Real profile: place a paper order (persisted to trading/paper-execution.db)
    const realOrder = await h.invoke<ExecutionOrderRecord>(IPC_CHANNELS.EXECUTION_PLACE_ORDER, {
      symbol: '600519',
      market: 'CN_A',
      name: 'Moutai',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(1500),
      executionMode: 'paper'
    })
    expect(realOrder.ok).toBe(true)
    expect(fs.existsSync(resolvePaperTradingDbPath(h.storagePaths.userDataDir, 'real'))).toBe(true)
    expect(fs.existsSync(resolvePaperTradingDbPath(h.storagePaths.userDataDir, 'demo'))).toBe(false)

    // 2. Real profile: Scheme A blocks live_bridge dispatch even when enabled & confirmed
    const enableBridge = await h.invoke<AutoExecutionStateSnapshot>(
      IPC_CHANNELS.EXECUTION_UPDATE_CONFIG,
      {
        liveBridgeEnabled: true,
        adapter: 'miniqmt_loopback',
        endpointUrl: 'http://127.0.0.1:18899/order',
        requireHumanConfirmForLive: false
      }
    )
    expect(enableBridge.ok).toBe(true)
    if (enableBridge.ok) {
      expect(enableBridge.data.riskStatus.liveDispatchDisabledReason).toBeTruthy()
    }

    const liveOrderRes = await h.invoke<ExecutionOrderRecord>(IPC_CHANNELS.EXECUTION_PLACE_ORDER, {
      symbol: '600519',
      market: 'CN_A',
      name: 'Moutai',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(100),
      executionMode: 'live_bridge'
    })
    expect(liveOrderRes.ok).toBe(true)
    if (liveOrderRes.ok) {
      expect(liveOrderRes.data.status).toBe('rejected')
      expect(liveOrderRes.data.status).not.toBe('filled')
      expect(liveOrderRes.data.status).not.toBe('queued')
    }
    const realStateAfter = await h.invoke<AutoExecutionStateSnapshot>(IPC_CHANNELS.EXECUTION_GET_STATE)
    expect(realStateAfter.ok).toBe(true)
    if (realStateAfter.ok) {
      expect(realStateAfter.data.auditLogs.some((a) => a.eventType === 'live_preview_blocked')).toBe(true)
    }

    // 3. Switch to demo profile -> completely separate DB (zero real orders), and liveBridgeEnabled hard-blocked!
    const swRes = await h.invoke(IPC_CHANNELS.APP_SWITCH_PROFILE, 'demo')
    expect(swRes.ok).toBe(true)

    const demoState = await h.invoke<AutoExecutionStateSnapshot>(IPC_CHANNELS.EXECUTION_GET_STATE)
    expect(demoState.ok).toBe(true)
    if (demoState.ok) {
      expect(demoState.data.orders).toHaveLength(0)
      expect(demoState.data.paperPositions).toHaveLength(0)
      expect(fs.existsSync(resolvePaperTradingDbPath(h.storagePaths.userDataDir, 'demo'))).toBe(true)
    }

    const demoLiveBlocked = await h.invoke(IPC_CHANNELS.EXECUTION_UPDATE_CONFIG, {
      liveBridgeEnabled: true,
      adapter: 'miniqmt_loopback',
      endpointUrl: 'http://127.0.0.1:18899/order'
    })
    expect(demoLiveBlocked.ok).toBe(false)

    // 4. P1-01: Offline/stale cached sentiment quote MUST NOT trigger an auto rule via IPC!
    const ruleRes = await h.invoke(IPC_CHANNELS.EXECUTION_UPSERT_RULE, {
      symbol: '000001',
      market: 'CN_A',
      name: 'Ping An',
      side: 'buy',
      ruleKind: 'limit_up_breakout',
      triggerPriceScaled: toScaledPrice(12.0),
      quantityShares: 100,
      maxAmountMinor: toMinorUnits(5000, 'CNY'),
      executionMode: 'paper',
      enabled: true
    })
    expect(ruleRes.ok).toBe(true)

    // Seed offline cached sentiment on shortTermDataService
    vi.spyOn(h.runtime.getShortTermDataService(), 'getCachedSentiment').mockReturnValue({
      tradeDate: '2026-12-13',
      emotionPhase: 'repair',
      emotionScore: 55,
      limitUpCount: 1,
      brokenBoardCount: 0,
      limitDownCount: 0,
      sealRatePct: 100,
      brokenBoardRatePct: 0,
      maxConsecutiveBoards: 2,
      spaceDragon: null,
      topThemes: [],
      boardLadder: [
        {
          boards: 2,
          count: 1,
          stocks: [
            {
              symbol: '000001',
              name: 'Ping An',
              market: 'CN_A',
              changePct: 10.0,
              latestPrice: 12.5,
              consecutiveBoards: 2,
              firstSealTime: '09:35:00',
              lastSealTime: '09:35:00',
              reopenCount: 0,
              turnoverRatePct: 5.0,
              sealedAmountYuan: 10_000_000,
              industryOrTheme: 'Finance',
              isBrokenBoard: false
            }
          ]
        }
      ],
      brokenBoardList: [],
      dragonTigerList: [],
      riskDisciplineNote: 'Note',
      disclaimer: 'Disclaimer',
      source: 'cached_offline',
      offlineFallback: true,
      fetchedAt: '2026-12-13T07:00:00.000Z'
    })

    const evalRes = await h.invoke<EvaluateAutoRulesResult>(IPC_CHANNELS.EXECUTION_EVALUATE_RULES, {})
    expect(evalRes.ok).toBe(true)
    if (evalRes.ok) {
      expect(evalRes.data.triggeredCount).toBe(0)
      expect(evalRes.data.ordersCreated).toHaveLength(0)
    }
  })

  it('[P1-28] enforces OCR watchlist previewToken binding (rejects edited text) and rolls back atomically on unexpected DB failure', async () => {
    const h = await createIntegrationHarness({ initialProfile: 'real' })

    // 1. Preview returns a bound previewToken
    const rawPreviewText = 'CN:600519 1400\nUS:AAPL 220'
    const previewRes = await h.invoke<OcrWatchlistBatchImportResult>(
      IPC_CHANNELS.OCR_IMPORT_WATCHLIST_TEXT,
      { rawText: rawPreviewText, commit: false }
    )
    expect(previewRes.ok).toBe(true)
    if (!previewRes.ok) return
    expect(previewRes.data.extractedCount).toBe(2)
    expect(previewRes.data.previewToken).toBeTruthy()
    const token = previewRes.data.previewToken!

    // 2. Editing rawText after preview MUST fail with INVALID_PREVIEW_TOKEN!
    const tamperedCommit = await h.invoke<OcrWatchlistBatchImportResult>(
      IPC_CHANNELS.OCR_IMPORT_WATCHLIST_TEXT,
      { rawText: `${rawPreviewText}\nUS:NVDA 140`, commit: true, previewToken: token }
    )
    expect(tamperedCommit.ok).toBe(false)
    if (!tamperedCommit.ok) {
      expect(tamperedCommit.error).toBe('INVALID_PREVIEW_TOKEN')
    }

    // Verify 0 items were written on rejected commit
    const wlAfterTamper = h.runtime.getRepositories()!.portfolio.listWatchlist()
    expect(wlAfterTamper).toHaveLength(0)

    // 3. Atomic SQLite transaction rollback on unexpected non-CONFLICT failure on item #2:
    //    Inject a temporary BEFORE INSERT trigger that fails ONLY on AAPL so 600519 inserts first, then AAPL aborts ->
    //    ENTIRE batch must roll back so 600519 is NOT persisted!
    const engine = h.profileManager.getCurrentEngine()!
    engine.exec(`
      CREATE TEMP TRIGGER fail_aapl_watchlist
      BEFORE INSERT ON watchlist_items
      WHEN NEW.symbol = 'AAPL'
      BEGIN
        SELECT RAISE(ABORT, 'simulated_unexpected_db_error');
      END;
    `)

    const failedBatch = await h.invoke<OcrWatchlistBatchImportResult>(
      IPC_CHANNELS.OCR_IMPORT_WATCHLIST_TEXT,
      { rawText: rawPreviewText, commit: true, previewToken: token }
    )
    expect(failedBatch.ok).toBe(true)
    if (failedBatch.ok) {
      expect(failedBatch.data.addedCount).toBe(0)
      expect(failedBatch.data.addedSymbols).toEqual([])
      expect(failedBatch.data.failedCount).toBe(1)
      expect(failedBatch.data.errorMessages?.length).toBe(1)
      expect(failedBatch.data.errorMessages?.[0]).toContain('AAPL')
    }
    // Zero partial inserts persisted in SQLite!
    expect(h.runtime.getRepositories()!.portfolio.listWatchlist()).toHaveLength(0)

    // 4. Drop fault trigger -> clean preview + commit succeeds atomically
    engine.exec('DROP TRIGGER temp.fail_aapl_watchlist')
    const freshPreview = await h.invoke<OcrWatchlistBatchImportResult>(
      IPC_CHANNELS.OCR_IMPORT_WATCHLIST_TEXT,
      { rawText: rawPreviewText, commit: false }
    )
    expect(freshPreview.ok).toBe(true)
    const freshToken = freshPreview.ok ? freshPreview.data.previewToken! : ''
    const okCommit = await h.invoke<OcrWatchlistBatchImportResult>(
      IPC_CHANNELS.OCR_IMPORT_WATCHLIST_TEXT,
      { rawText: rawPreviewText, commit: true, previewToken: freshToken }
    )
    expect(okCommit.ok).toBe(true)
    if (okCommit.ok) {
      expect(okCommit.data.addedCount).toBe(2)
      expect(okCommit.data.failedCount).toBe(0)
      expect(okCommit.data.skippedDuplicatesCount).toBe(0)
    }
    expect(h.runtime.getRepositories()!.portfolio.listWatchlist()).toHaveLength(2)

    // 5. Reusing consumed previewToken fails with INVALID_PREVIEW_TOKEN
    const replayCommit = await h.invoke(IPC_CHANNELS.OCR_IMPORT_WATCHLIST_TEXT, {
      rawText: rawPreviewText,
      commit: true,
      previewToken: freshToken
    })
    expect(replayCommit.ok).toBe(false)
    if (!replayCommit.ok) {
      expect(replayCommit.error).toBe('INVALID_PREVIEW_TOKEN')
    }
  })

  it('[P1-24] strips dossier.name and free-text report thesis/summary in privacyRatioOnly follow-up Q&A and rejects mismatched assetId', async () => {
    const h = await createIntegrationHarness({ initialProfile: 'real' })
    const repos = h.runtime.getRepositories()!

    const acc = repos.portfolio.upsertAccount({
      name: 'Secret Account 8362517',
      institution: 'Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    const moutai = repos.portfolio.upsertAsset({
      accountId: acc.id,
      groupId: 'grp-default-invest',
      symbol: '600519',
      name: 'Canary Name 8362517 Moutai',
      market: 'CN_A',
      assetClass: 'equity_cn',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      includeInInvestment: true
    })
    const otherAsset = repos.portfolio.upsertAsset({
      accountId: acc.id,
      groupId: 'grp-default-invest',
      symbol: '000858',
      name: 'Wrong Asset Wuliangye 8362517',
      market: 'CN_A',
      assetClass: 'equity_cn',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      includeInInvestment: true
    })

    // Seed a past full-amounts research report whose thesis & summary contain canary 8362517
    const engine = h.profileManager.getCurrentEngine()!
    const artifact = {
      title: 'Full Amounts Canary Report 8362517',
      summary: 'Summary containing private balance 8362517 CNY in Secret Account 8362517',
      signals: [
        {
          symbol: '600519',
          market: 'CN_A',
          assetId: moutai.id,
          finalAction: 'hold',
          adjustedScore: 76,
          confidence: 0.8,
          thesis: 'Private thesis mentioning 8362517 exact balance and Secret Account 8362517'
        }
      ]
    }
    engine.run(
      `INSERT INTO agent_analysis_reports (
        id, profile, symbol, strategy_lens, provider, model_label, privacy_mode, as_of_date,
        scope, group_scope_key, prompt_hash, title, summary, artifact_json, created_at
      ) VALUES (
        'rep-canary-1', 'real', '600519', 'rebalance_value', 'manual_paste', 'test', 'full_amounts',
        '2026-12-13', 'net_worth', 'ALL', 'hash-1', ?, ?, ?, '2026-12-13T10:00:00.000Z'
      )`,
      artifact.title,
      artifact.summary,
      JSON.stringify(artifact)
    )

    // 1. Ratio-only follow-up MUST omit dossier.name, latestRep.thesis, and latestRep.summary!
    //    Pass mismatched otherAsset.id to also verify assetId consistency check ignores wrong assetId.
    const ratioRes = await h.invoke<SymbolFollowUpResult>(IPC_CHANNELS.AGENT_ASK_SYMBOL_FOLLOWUP, {
      symbol: '600519',
      market: 'CN_A',
      assetId: otherAsset.id,
      question: 'Check valuation risk?',
      privacyRatioOnly: true,
      copyOnly: true
    })
    expect(ratioRes.ok).toBe(true)
    if (ratioRes.ok) {
      expect(ratioRes.data.promptText).toContain('Security: 600519 (CN_A)')
      expect(ratioRes.data.promptText).toContain('action=hold')
      expect(ratioRes.data.promptText).toContain('score=76')
      expect(ratioRes.data.promptText).not.toContain('8362517')
      expect(ratioRes.data.promptText).not.toContain('Canary Name')
      expect(ratioRes.data.promptText).not.toContain('Wrong Asset')
      expect(ratioRes.data.promptText).not.toContain('Private thesis')
      expect(ratioRes.data.promptText).not.toContain('Secret Account')
    }
  })

  it('[P1-26] enforces assertProxyHealthyForOutbound on FUNDAMENTALS_GET and MACRO_RISK_GET', async () => {
    const h = await createIntegrationHarness({ initialProfile: 'real', proxyFail: true })

    const fundRes = await h.invoke(IPC_CHANNELS.FUNDAMENTALS_GET, {
      symbol: '600519',
      market: 'CN_A',
      forceRefresh: true
    })
    expect(fundRes.ok).toBe(false)
    if (!fundRes.ok) {
      expect(fundRes.error).toBe('PROXY_UNREACHABLE')
    }

    const macroRes = await h.invoke(IPC_CHANNELS.MACRO_RISK_GET, { forceRefresh: true })
    expect(macroRes.ok).toBe(false)
    if (!macroRes.ok) {
      expect(macroRes.error).toBe('PROXY_UNREACHABLE')
    }
  })

  it('[3-CLI Bind & App Updater IPC] round-trips AGENT_BIND_PROVIDER_CLI and APP_UPDATE_* channels end-to-end', async () => {
    const exePayload = Buffer.from('MZ-FAKE-VERIFIED-GILDSTEP-1.0.2-INSTALLER')
    const exeSha256 = crypto.createHash('sha256').update(exePayload).digest('hex')
    const sumsText = `${exeSha256}  Gildstep-Setup-1.0.2.exe\n`

    const h = await createIntegrationHarness({
      initialProfile: 'real',
      mockCliExec: async (_cmd, args) => {
        if (args.includes('--version')) {
          return { exitCode: 0, stdout: 'claude 2.1.0\n', stderr: '' }
        }
        return { exitCode: 0, stdout: 'Usage: claude --print --output-format json --json-schema\n', stderr: '' }
      },
      mockUpdateCheck: async () => ({
        status: 'update_available',
        currentVersion: '1.0.1',
        latestVersion: '1.0.2',
        updateAvailable: true,
        releaseName: 'v1.0.2',
        releaseNotesSummary: 'Release 1.0.2 notes',
        releaseUrl: 'https://github.com/suirinx/gildstep/releases/tag/v1.0.2',
        publishedAt: '2026-12-14T00:00:00Z',
        installerAssetName: 'Gildstep-Setup-1.0.2.exe',
        installerAssetUrl:
          'https://github.com/suirinx/gildstep/releases/download/v1.0.2/Gildstep-Setup-1.0.2.exe',
        portableAssetName: 'Gildstep-1.0.2-portable.exe',
        portableAssetUrl:
          'https://github.com/suirinx/gildstep/releases/download/v1.0.2/Gildstep-1.0.2-portable.exe',
        sha256SumsUrl:
          'https://github.com/suirinx/gildstep/releases/download/v1.0.2/SHA256SUMS.txt',
        checkedAt: FIXED_NOW.toISOString(),
        errorMessage: null
      }),
      mockUpdaterFetchAsset: async (url) => {
        if (url.endsWith('SHA256SUMS.txt')) return Buffer.from(sumsText, 'utf8')
        return exePayload
      }
    })

    // 1. Unified 3-CLI bind via AGENT_BIND_PROVIDER_CLI
    const bindRes = await h.invoke<BindLocalAgentCliResult>(IPC_CHANNELS.AGENT_BIND_PROVIDER_CLI, {
      provider: 'claude',
      verifyProtocol: true
    })
    expect(bindRes.ok).toBe(true)
    if (bindRes.ok) {
      expect(bindRes.data.provider).toBe('claude')
      expect(bindRes.data.bound).toBe(true)
      expect(bindRes.data.protocolVerified).toBe(true)
    }

    // 2. App Updater settings & full check -> download -> verify -> install round-trip
    const initialState = await h.invoke<AppUpdateStateSnapshot>(IPC_CHANNELS.APP_UPDATE_GET_STATE)
    expect(initialState.ok).toBe(true)
    if (initialState.ok) {
      expect(initialState.data.settings).toEqual({
        autoCheckOnStartup: true,
        autoDownloadUpdates: false
      })
    }

    const updatedSettings = await h.invoke<AppUpdateStateSnapshot>(
      IPC_CHANNELS.APP_UPDATE_SET_SETTINGS,
      { autoCheckOnStartup: false, autoDownloadUpdates: true }
    )
    expect(updatedSettings.ok).toBe(true)
    if (updatedSettings.ok) {
      expect(updatedSettings.data.settings).toEqual({
        autoCheckOnStartup: false,
        autoDownloadUpdates: true
      })
    }

    const checkRes = await h.invoke<GithubUpdateCheckResult>(IPC_CHANNELS.APP_CHECK_GITHUB_UPDATE, {
      force: true
    })
    expect(checkRes.ok).toBe(true)

    const dlRes = await h.invoke<AppUpdateStateSnapshot>(IPC_CHANNELS.APP_UPDATE_DOWNLOAD, {
      force: false
    })
    expect(dlRes.ok).toBe(true)
    if (dlRes.ok) {
      expect(dlRes.data.download.status).toBe('ready_to_install')
      expect(dlRes.data.download.sha256Verified).toBe(true)
    }

    const instRes = await h.invoke<AppUpdateInstallResult>(IPC_CHANNELS.APP_UPDATE_INSTALL, {
      silent: true
    })
    expect(instRes.ok).toBe(true)
    if (instRes.ok) {
      expect(instRes.data.launched).toBe(true)
      expect(instRes.data.isPortable).toBe(false)
      expect(h.getPreUpgradeBackupCalled()).toBe(true)
      expect(h.spawnedInstallers).toHaveLength(1)
      expect(h.spawnedInstallers[0].args).toEqual(['/S'])
      expect(h.getQuitRequested()).toBe(true)
    }
  })

  it('[P1-25] blocks MCP simulate_pretrade_impact binary-search oracle probes of investable cash & net worth in privacy_ratio_only', async () => {
    const h = await createIntegrationHarness({ initialProfile: 'real' })
    const repos = h.runtime.getRepositories()!

    // Seed real cash (83,625.17 CNY = 8362517 minor) + position so real DecisionWorkbenchService computes real redlines
    const acc = repos.portfolio.upsertAccount({
      name: 'Secret Account 8362517',
      institution: 'Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    repos.portfolio.recordCashCheckpoint({
      accountId: acc.id,
      currency: 'CNY',
      observedDate: '2026-12-13',
      observedTotalBalanceMinor: 8362517,
      frozenBalanceMinor: 0
    })
    const etf = repos.portfolio.upsertAsset({
      accountId: acc.id,
      groupId: 'grp-default-invest',
      symbol: '510300',
      name: 'CSI300 Canary 8362517',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      includeInInvestment: true
    })
    repos.portfolio.recordTrade({
      assetId: etf.id,
      accountId: acc.id,
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      linkCashAccount: false,
      quantityScaled: toScaledQty(10000),
      unitPriceScaled: toScaledPrice(4.0),
      grossAmountMinor: toMinorUnits(40_000, 'CNY'),
      currency: 'CNY',
      txFxRateMicros: 1_000_000
    })
    repos.portfolio.setManualQuoteOverride(etf.id, toScaledPrice(4.0))

    const realDecisionSvc = new DecisionWorkbenchService({ nowProvider: () => FIXED_NOW })
    const mcp = new McpService({
      securityDir: h.storagePaths.securityDir,
      appVersion: '1.0.1',
      guard: h.guard,
      withAuthorizedRepos: (fn) => {
        const access: McpReposAccess = {
          portfolio: repos.portfolio,
          obligations: repos.obligations,
          settingsAlerts: repos.settingsAlerts,
          decisionWorkbenchService: realDecisionSvc
        }
        return fn(access)
      }
    })
    mcpsToStop.push(mcp)
    await mcp.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })

    // Send 3 vastly different arbitrary minor-unit probes (100 minor vs exact cash 8362517 vs huge 999999999)
    const probeSmall = await mcp.handleReadOnlyToolCall(
      'simulate_pretrade_impact',
      { symbol: '510300', market: 'CN_ETF', action: 'buy', plannedAmountMinor: 100 },
      { callerAuthOk: true }
    )
    const probeCanary = await mcp.handleReadOnlyToolCall(
      'simulate_pretrade_impact',
      { symbol: '510300', market: 'CN_ETF', action: 'buy', plannedAmountMinor: 8362517 },
      { callerAuthOk: true }
    )
    const probeHuge = await mcp.handleReadOnlyToolCall(
      'simulate_pretrade_impact',
      { symbol: '510300', market: 'CN_ETF', action: 'buy', plannedAmountMinor: 999_999_999 },
      { callerAuthOk: true }
    )

    expect(probeSmall.ok).toBe(true)
    expect(probeCanary.ok).toBe(true)
    expect(probeHuge.ok).toBe(true)
    if (probeSmall.ok && probeCanary.ok && probeHuge.ok) {
      // All three arbitrary probes yield identical redacted ratio results (0 bits leaked about exact cash or net worth!)
      expect(probeSmall.data).toEqual(probeCanary.data)
      expect(probeCanary.data).toEqual(probeHuge.data)
      expect(probeCanary.data.probeCalibrationMode).toBe('portfolio_ratio_bucket')
      expect(probeCanary.data.probeWeightBps).toBe(500)
      expect(probeCanary.data.arbitraryAmountInputIgnored).toBe(true)
      const json = JSON.stringify(probeCanary)
      expect(json).not.toContain('8362517')
      expect(json).not.toContain('83,625.17')
      expect(json).not.toMatch(/Minor"|Scaled"|Micros"/)
    }
  })
})
