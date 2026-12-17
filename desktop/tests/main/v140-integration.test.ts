import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  IPC_CHANNELS,
  type BuildSchwabAuthUrlResult,
  type IpcResult,
  type PickBrokerDropFolderResult
} from '../../src/shared/types/ipc'
import type {
  BrokerSyncCommitResult,
  BrokerSyncPreviewResult,
  BrokerSyncStatusSnapshot,
  ProfileId,
  WatchlistNextActionItem
} from '../../src/shared/types/domain'
import { QTY_SCALE, toFxMicros, toMinorUnits, toScaledPrice } from '../../src/shared/engine/money'
import { MarketCacheDb } from '../../src/main/db/marketCacheDb'
import { ensureStorageDirectories, ProfileManager, resolveStoragePaths } from '../../src/main/db/profiles'
import { SecurityGuard, type IpcEventLike } from '../../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import {
  BROKER_SYNC_CONFIG_FILENAME,
  BrokerSyncService,
  type BrokerFetchFn
} from '../../src/main/services/broker/brokerSyncService'
import type { SafeStorageLike } from '../../src/main/services/ocr/ocrService'
import { PrivacyNotifier } from '../../src/main/services/notifier'
import { QuoteService } from '../../src/main/services/quotes/quoteService'
import { QuoteSessionClient, type ElectronSessionLike } from '../../src/main/services/quotes/sessionClient'
import {
  MCP_BROKER_TRADE_TOOLS,
  MCP_DESTRUCTIVE_TOOLS,
  MCP_READ_ONLY_TOOLS,
  MCP_SUPPORTED_TOOLS,
  MCP_TOOL_METADATA,
  MCP_WRITE_TOOLS,
  getMcpToolCategory
} from '../../src/main/services/mcp/mcpService'
import {
  createGuardWriteGateBridge,
  createWindowEventBroadcaster,
  registerIpcHandlers,
  type DesktopDialogsLike,
  type IpcMainRegistrarLike,
  type RegisteredIpcRuntime,
  type WebContentsSenderLike
} from '../../src/main/ipc/registerIpc'

const FIXED_NOW = new Date('2026-12-14T10:00:00.000Z')
const tempDirs: string[] = []
const runtimesToDispose: RegisteredIpcRuntime[] = []
const managersToClose: ProfileManager[] = []

function makeTempDir(prefix = 'hf-v140-int-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createMockSafeStorage(available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain: string) => Buffer.from(`dpapi-enc::${plain}`, 'utf-8'),
    decryptString: (buf: Buffer) => {
      const text = buf.toString('utf-8')
      if (!text.startsWith('dpapi-enc::')) {
        throw new Error('corrupt dpapi payload')
      }
      return text.slice('dpapi-enc::'.length)
    }
  }
}

afterEach(() => {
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

async function createV140Harness(
  options: {
    nowProvider?: () => Date
    safeStorageAvailable?: boolean
    brokerFetchImpl?: BrokerFetchFn
    dialogs?: Partial<DesktopDialogsLike>
  } = {}
) {
  const tmpDir = makeTempDir()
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

  const brokerSessionMock: ElectronSessionLike = {
    setProxy: vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined),
    fetch: vi.fn(async () => new Response('{}', { status: 404 }))
  }

  const quoteSessionClient = new QuoteSessionClient({
    session: quoteSessionMock,
    initialProxyConfig: { mode: 'direct', protocol: 'http', host: '', port: 0 }
  })

  const nowFn = options.nowProvider ?? (() => FIXED_NOW)
  const quoteService = new QuoteService({
    sessionClient: quoteSessionClient,
    nowProvider: () => nowFn().getTime()
  })

  const brokerSyncService = new BrokerSyncService({
    securityDir: storagePaths.securityDir,
    safeStorage: createMockSafeStorage(options.safeStorageAvailable ?? true),
    session: brokerSessionMock,
    fetchImpl: options.brokerFetchImpl,
    nowProvider: nowFn,
    sleepImpl: async () => undefined
  })

  const notifier = new PrivacyNotifier({
    getActiveProfile: () => profileManager.getActiveProfile(),
    notificationFactory: {
      isSupported: () => false,
      create: () => ({ show: vi.fn() })
    }
  })

  const mockWebContents: WebContentsSenderLike = {
    isDestroyed: () => false,
    send: vi.fn()
  }
  const broadcaster = createWindowEventBroadcaster(() => mockWebContents)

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

  const marketCacheDb = new MarketCacheDb(
    storagePaths.marketCacheDbPath ?? path.join(storagePaths.userDataDir, 'cache', 'market-cache.db'),
    { nowProvider: nowFn }
  )

  const runtime = registerIpcHandlers({
    ipcMain,
    appVersion: '1.4.0',
    storagePaths,
    guard,
    profileManager,
    writeGateBridge,
    quoteSessionClient,
    quoteService,
    marketCacheDb,
    brokerSyncService,
    notifier,
    dialogs: {
      showOpenDialog:
        options.dialogs?.showOpenDialog ?? (async () => ({ canceled: true, filePaths: [] })),
      showOpenDirectoryDialog:
        options.dialogs?.showOpenDirectoryDialog ??
        (async () => ({ canceled: true, filePaths: [] })),
      showSaveDialog: options.dialogs?.showSaveDialog ?? (async () => ({ canceled: true }))
    },
    windowControls: {
      minimize: vi.fn(),
      toggleMaximize: () => false,
      close: vi.fn(),
      isMaximized: () => false
    },
    openPathInOsExplorer: async () => '',
    broadcaster,
    nowProvider: nowFn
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

  const repos = runtime.getRepositories()!
  const engine = profileManager.getCurrentEngine()!

  // Seed historical & live USD/CNY FX rate so USD broker trades commit cleanly inside CNY base profile
  engine.run(
    `INSERT OR REPLACE INTO fx_rates (pair, rate_micros, quote_at, fetched_at, source, manual_override_micros)
     VALUES ('USD/CNY', ?, '2026-12-14T08:00:00Z', '2026-12-14T08:00:00Z', 'live', NULL)`,
    toFxMicros(7.25)
  )
  repos.portfolio.saveFxBatch(
    [
      {
        pair: 'USD/CNY',
        rateMicros: toFxMicros(7.25),
        quoteAt: '2026-11-01T00:00:00Z',
        source: 'manual',
        fetchedAt: '2026-11-01T00:00:00Z',
        manualOverrideMicros: null
      }
    ],
    '2026-11-01'
  )

  const investGroup = repos.portfolio.listGroups().find((g) => g.scope === 'investment')!
  const brokerAccount = repos.portfolio.upsertAccount({
    name: 'US Multi-Broker Account',
    institution: 'IBKR / Schwab / Firstrade',
    accountType: 'broker',
    defaultCurrency: 'USD',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: investGroup.id
  })

  return {
    tmpDir,
    storagePaths,
    guard,
    profileManager,
    repos,
    engine,
    quoteSessionClient,
    brokerSessionMock,
    brokerSyncService,
    runtime,
    invoke,
    brokerAccount
  }
}

const SAMPLE_IBKR_FLEX_XML = `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse queryName="GildstepSync" type="AF">
  <FlexStatements count="1">
    <FlexStatement accountId="U7654321">
      <OpenPositions>
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="STK" symbol="AAPL" description="APPLE INC" listingExchange="NASDAQ" currency="USD" position="10" costBasisPrice="200.00" markPrice="225.00" positionValue="2250.00" />
      </OpenPositions>
      <Trades>
        <Trade levelOfDetail="EXECUTION" assetCategory="STK" symbol="AAPL" description="APPLE INC" listingExchange="NASDAQ" currency="USD" tradeDate="20261202" buySell="BUY" quantity="10" tradePrice="200.00" proceeds="-2000.00" ibCommission="-1.00" netCash="-2001.00" tradeID="IBKR-T-101" />
      </Trades>
      <CashTransactions>
        <CashTransaction type="Deposits/Withdrawals" dateTime="20261201" amount="5000.00" currency="USD" description="Wire Deposit" transactionID="IBKR-C-100" />
        <CashTransaction type="Dividends" dateTime="20261205" amount="25.00" currency="USD" symbol="AAPL" listingExchange="NASDAQ" description="AAPL Cash Dividend" transactionID="IBKR-C-102" />
      </CashTransactions>
      <CashReport>
        <CashReportCurrency currency="USD" endingCash="3024.00" />
      </CashReport>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`

const SAMPLE_SCHWAB_TX_CSV = [
  '"Transactions for account Individual ...9988 as of 12/10/2026"',
  '""',
  '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
  '"11/10/2026","Wire Received","","INCOMING WIRE","","","","$3,000.00"',
  '"11/15/2026","Buy","MSFT","MICROSOFT CORP","4","$400.00","$0.25","($1,600.25)"',
  '"12/01/2026 as of 11/30/2026","Cash Dividend","MSFT","MICROSOFT CORP","","","","$12.00"',
  '"12/01/2026 as of 11/30/2026","NRA Tax Adj","MSFT","NON-RESIDENT ALIEN TAX","","","","($1.20)"',
  '"Transactions Total","","","","","","","$1,410.55"'
].join('\n')

const SAMPLE_FIRSTRADE_OFX = `OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX>
  <INVSTMTMSGSRSV1>
    <INVSTMTTRNRS>
      <INVSTMTRS>
        <CURDEF>USD
        <INVTRANLIST>
          <INVBANKTRAN>
            <STMTTRN>
              <TRNTYPE>CREDIT
              <DTPOSTED>20261110120000[-5:EST]
              <TRNAMT>2500.00
              <FITID>FT-DEP-1
              <NAME>ACH DEPOSIT
            </STMTTRN>
          </INVBANKTRAN>
          <BUYSTOCK>
            <INVBUY>
              <INVTRAN>
                <FITID>FT-BUY-NVDA-1
                <DTTRADE>20261118120000[-5:EST]
                <MEMO>BUY 5 NVDA @ 140.00
              </INVTRAN>
              <SECID>
                <UNIQUEID>67066G104
                <UNIQUEIDTYPE>CUSIP
              </SECID>
              <UNITS>5
              <UNITPRICE>140.00
              <COMMISSION>0
              <FEES>0.05
              <TOTAL>-700.05
            </INVBUY>
          </BUYSTOCK>
        </INVTRANLIST>
        <INVPOSLIST>
          <POSSTOCK>
            <INVPOS>
              <SECID>
                <UNIQUEID>67066G104
                <UNIQUEIDTYPE>CUSIP
              </SECID>
              <UNITS>5
              <UNITPRICE>145.00
              <MKTVAL>725.00
            </INVPOS>
          </POSSTOCK>
        </INVPOSLIST>
        <INVBAL>
          <AVAILCASH>1799.95
        </INVBAL>
      </INVSTMTRS>
    </INVSTMTTRNRS>
  </INVSTMTMSGSRSV1>
  <SECLISTMSGSRSV1>
    <SECLIST>
      <STOCKINFO>
        <SECINFO>
          <SECID>
            <UNIQUEID>67066G104
            <UNIQUEIDTYPE>CUSIP
          </SECID>
          <SECNAME>NVIDIA CORP
          <TICKER>NVDA
        </SECINFO>
      </STOCKINFO>
    </SECLIST>
  </SECLISTMSGSRSV1>
</OFX>`

describe('Gildstep v1.4.0 End-to-End IPC Integration: Multi-Broker Read-Only Sync, Reconciliation & P2-05 Refactors', () => {
  it('wires BROKER_SYNC_GET_STATUS, BROKER_SYNC_UPDATE_CONFIG (DPAPI + zero secret leak), BROKER_SYNC_BUILD_SCHWAB_AUTH_URL & BROKER_SYNC_PICK_DROP_FOLDER', async () => {
    const dropDir = makeTempDir('hf-v140-ft-drop-')
    const h = await createV140Harness({
      dialogs: {
        showOpenDirectoryDialog: async () => ({ canceled: false, filePaths: [dropDir] })
      }
    })

    // 1. Initial status across all 3 providers
    const initRes = await h.invoke<BrokerSyncStatusSnapshot>(IPC_CHANNELS.BROKER_SYNC_GET_STATUS)
    expect(initRes.ok).toBe(true)
    if (!initRes.ok) return
    expect(initRes.data.safeStorageAvailable).toBe(true)
    expect(initRes.data.providers.map((p) => p.provider)).toEqual(['ibkr', 'schwab', 'firstrade'])
    expect(initRes.data.providers.every((p) => !p.configured)).toBe(true)

    // 2. Configure IBKR & Schwab secrets via IPC -> DPAPI encrypted on disk, zero plaintext in IPC status
    const ibkrSecret = 'IBKR-SECRET-TOKEN-ALPHA'
    const schwabClientId = 'SCHWAB-APP-KEY-BETA'
    const schwabClientSecret = 'SCHWAB-APP-SECRET-GAMMA'
    const schwabRefresh = 'SCHWAB-REFRESH-DELTA'

    const ibkrCfgRes = await h.invoke<BrokerSyncStatusSnapshot>(
      IPC_CHANNELS.BROKER_SYNC_UPDATE_CONFIG,
      {
        provider: 'ibkr',
        targetAccountId: h.brokerAccount.id,
        ibkrFlexToken: ibkrSecret,
        ibkrQueryId: '900123'
      }
    )
    expect(ibkrCfgRes.ok).toBe(true)
    if (!ibkrCfgRes.ok) return
    const ibkrConn = ibkrCfgRes.data.providers.find((p) => p.provider === 'ibkr')!
    expect(ibkrConn.configured).toBe(true)
    expect(ibkrConn.hasTokenOrSecret).toBe(true)
    expect(ibkrConn.ibkrQueryId).toBe('900123')

    const schwabCfgRes = await h.invoke<BrokerSyncStatusSnapshot>(
      IPC_CHANNELS.BROKER_SYNC_UPDATE_CONFIG,
      {
        provider: 'schwab',
        targetAccountId: h.brokerAccount.id,
        schwabClientId,
        schwabClientSecret,
        schwabRefreshToken: schwabRefresh,
        schwabAccountHash: 'HASH-9988'
      }
    )
    expect(schwabCfgRes.ok).toBe(true)
    if (!schwabCfgRes.ok) return
    expect(JSON.stringify(schwabCfgRes.data)).not.toContain(ibkrSecret)
    expect(JSON.stringify(schwabCfgRes.data)).not.toContain(schwabClientId)
    expect(JSON.stringify(schwabCfgRes.data)).not.toContain(schwabClientSecret)
    expect(JSON.stringify(schwabCfgRes.data)).not.toContain(schwabRefresh)

    const diskRaw = fs.readFileSync(
      path.join(h.storagePaths.securityDir, BROKER_SYNC_CONFIG_FILENAME),
      'utf-8'
    )
    expect(diskRaw).not.toContain(ibkrSecret)
    expect(diskRaw).not.toContain(schwabClientId)
    expect(diskRaw).not.toContain(schwabClientSecret)
    expect(diskRaw).not.toContain(schwabRefresh)

    // 3. Build Schwab OAuth2 loopback authorization URL (and reject non-loopback)
    const authRes = await h.invoke<BuildSchwabAuthUrlResult>(
      IPC_CHANNELS.BROKER_SYNC_BUILD_SCHWAB_AUTH_URL,
      { redirectUri: 'https://127.0.0.1:8182/callback' }
    )
    expect(authRes.ok).toBe(true)
    if (!authRes.ok) return
    expect(authRes.data.authUrl).toContain('https://api.schwabapi.com/v1/oauth/authorize')
    expect(authRes.data.authUrl).toContain(`client_id=${schwabClientId}`)
    expect(authRes.data.redirectUri).toBe('https://127.0.0.1:8182/callback')

    const badAuthRes = await h.invoke<BuildSchwabAuthUrlResult>(
      IPC_CHANNELS.BROKER_SYNC_BUILD_SCHWAB_AUTH_URL,
      { redirectUri: 'https://evil.example.com/callback' }
    )
    expect(badAuthRes.ok).toBe(false)
    if (!badAuthRes.ok) {
      expect(badAuthRes.error).toBe('VALIDATION_ERROR')
    }

    // 4. Pick Firstrade drop folder via native directory dialog
    const pickRes = await h.invoke<PickBrokerDropFolderResult>(
      IPC_CHANNELS.BROKER_SYNC_PICK_DROP_FOLDER
    )
    expect(pickRes.ok).toBe(true)
    if (!pickRes.ok) return
    expect(pickRes.data).toEqual({ canceled: false, folderPath: dropDir })
  })

  it('executes IBKR Flex XML preview + atomic ledger commit + 2nd-run duplicate detection + native pickFile support', async () => {
    const exportDir = makeTempDir('hf-v140-ibkr-file-')
    const xmlPath = path.join(exportDir, 'ibkr-flex.xml')
    fs.writeFileSync(xmlPath, SAMPLE_IBKR_FLEX_XML, 'utf-8')

    const h = await createV140Harness({
      dialogs: {
        showOpenDialog: async () => ({ canceled: false, filePaths: [xmlPath] })
      }
    })

    // 1. Fetch preview via native pickFile: true (reads local regular file <= 10 MiB)
    const previewRes = await h.invoke<BrokerSyncPreviewResult>(
      IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW,
      {
        provider: 'ibkr',
        targetAccountId: h.brokerAccount.id,
        pickFile: true
      }
    )
    expect(previewRes.ok).toBe(true)
    if (!previewRes.ok) return
    expect(previewRes.data.provider).toBe('ibkr')
    expect(previewRes.data.sourceLabel).toBe('ibkr-flex.xml')
    expect(previewRes.data.newTransactionsCount).toBe(3)
    expect(previewRes.data.duplicateTransactionsCount).toBe(0)
    expect(previewRes.data.positionDiffs).toHaveLength(1)
    expect(previewRes.data.positionDiffs[0]).toMatchObject({
      symbol: 'AAPL',
      status: 'missing_locally'
    })

    // 2. Commit all 3 transactions atomically + applyCashCalibration
    const commitRes = await h.invoke<BrokerSyncCommitResult>(
      IPC_CHANNELS.BROKER_SYNC_COMMIT_PREVIEW,
      {
        previewToken: previewRes.data.previewToken,
        selectedTxIndices: previewRes.data.transactions.map((t) => t.index),
        applyCashCalibration: true
      }
    )
    expect(commitRes.ok).toBe(true)
    if (!commitRes.ok) return
    expect(commitRes.data.importedTxCount).toBe(3)
    expect(commitRes.data.skippedCount).toBe(0)

    const positions = h.repos.portfolio.listPositions()
    const aaplPos = positions.find(
      (p) => p.accountId === h.brokerAccount.id && p.asset.symbol === 'AAPL'
    )
    expect(aaplPos).toBeDefined()
    expect(aaplPos!.quantityScaled).toBe(10 * QTY_SCALE)

    const usdCash = h.repos.portfolio
      .listCashBalances()
      .find((c) => c.accountId === h.brokerAccount.id && c.currency === 'USD')
    expect(usdCash?.totalMinor).toBe(302400)

    // 3. Re-fetch preview on the EXACT same IBKR XML -> 100% duplicates detected & position matched!
    const secondPreviewRes = await h.invoke<BrokerSyncPreviewResult>(
      IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW,
      {
        provider: 'ibkr',
        targetAccountId: h.brokerAccount.id,
        rawContent: SAMPLE_IBKR_FLEX_XML,
        fileName: 'ibkr-flex.xml'
      }
    )
    expect(secondPreviewRes.ok).toBe(true)
    if (!secondPreviewRes.ok) return
    expect(secondPreviewRes.data.newTransactionsCount).toBe(0)
    expect(secondPreviewRes.data.duplicateTransactionsCount).toBe(3)
    expect(secondPreviewRes.data.transactions.every((t) => t.duplicate)).toBe(true)
    expect(secondPreviewRes.data.positionDiffs[0].status).toBe('matched')
    expect(secondPreviewRes.data.cashDiffs[0].status).toBe('matched')
  })

  it('executes Charles Schwab CSV & Firstrade OFX (raw + drop-folder) previews, atomic commits & zero-API enforcement', async () => {
    const dropDir = makeTempDir('hf-v140-ft-scan-')
    fs.writeFileSync(path.join(dropDir, 'firstrade-2026.ofx'), SAMPLE_FIRSTRADE_OFX, 'utf-8')

    const h = await createV140Harness()

    // 1. Charles Schwab CSV preview + commit + 2nd-run duplicate detection
    const schwabPreview = await h.invoke<BrokerSyncPreviewResult>(
      IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW,
      {
        provider: 'schwab',
        targetAccountId: h.brokerAccount.id,
        rawContent: SAMPLE_SCHWAB_TX_CSV,
        fileName: 'schwab-tx.csv'
      }
    )
    expect(schwabPreview.ok).toBe(true)
    if (!schwabPreview.ok) return
    expect(schwabPreview.data.provider).toBe('schwab')
    expect(schwabPreview.data.newTransactionsCount).toBe(4)

    const schwabCommit = await h.invoke<BrokerSyncCommitResult>(
      IPC_CHANNELS.BROKER_SYNC_COMMIT_PREVIEW,
      {
        previewToken: schwabPreview.data.previewToken,
        selectedTxIndices: schwabPreview.data.transactions.map((t) => t.index)
      }
    )
    expect(schwabCommit.ok).toBe(true)
    if (!schwabCommit.ok) return
    expect(schwabCommit.data.importedTxCount).toBe(4)

    const msftPos = h.repos.portfolio
      .listPositions()
      .find((p) => p.accountId === h.brokerAccount.id && p.asset.symbol === 'MSFT')
    expect(msftPos?.quantityScaled).toBe(4 * QTY_SCALE)

    const schwabSecond = await h.invoke<BrokerSyncPreviewResult>(
      IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW,
      {
        provider: 'schwab',
        targetAccountId: h.brokerAccount.id,
        rawContent: SAMPLE_SCHWAB_TX_CSV,
        fileName: 'schwab-tx.csv'
      }
    )
    expect(schwabSecond.ok).toBe(true)
    if (!schwabSecond.ok) return
    expect(schwabSecond.data.newTransactionsCount).toBe(0)
    expect(schwabSecond.data.duplicateTransactionsCount).toBe(4)

    const crossChannel = await h.invoke<BrokerSyncPreviewResult>(
      IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW, {
        provider: 'firstrade', targetAccountId: h.brokerAccount.id,
        rawContent: SAMPLE_FIRSTRADE_OFX, fileName: 'other.ofx'
      }
    )
    expect(crossChannel).toMatchObject({ ok: false, error: 'BROKER_IMPORT_CHANNEL_LOCKED' })
    const separate = h.repos.portfolio.upsertAccount({
      name: 'Separate account', institution: 'Firstrade', accountType: 'broker', defaultCurrency: 'USD',
      isLiquidCash: true, includeInInvestment: true, groupId: h.brokerAccount.groupId
    })

    // 2. Firstrade API fetch MUST fail closed (zero password scraping)
    const ftApiReject = await h.invoke<BrokerSyncPreviewResult>(
      IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW,
      {
        provider: 'firstrade',
        targetAccountId: separate.id
      }
    )
    expect(ftApiReject.ok).toBe(false)
    if (!ftApiReject.ok) {
      expect(ftApiReject.error).toBe('VALIDATION_ERROR')
      expect(ftApiReject.message).toContain('Firstrade')
    }

    // 3. Configure Firstrade drop folder -> scanDropFolder -> atomic commit -> 2nd-run dedupe
    const ftCfg = await h.invoke<BrokerSyncStatusSnapshot>(
      IPC_CHANNELS.BROKER_SYNC_UPDATE_CONFIG,
      {
        provider: 'firstrade',
        targetAccountId: separate.id,
        firstradeDropFolderPath: dropDir
      }
    )
    expect(ftCfg.ok).toBe(true)

    const ftPreview = await h.invoke<BrokerSyncPreviewResult>(
      IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW,
      {
        provider: 'firstrade',
        targetAccountId: separate.id,
        scanDropFolder: true
      }
    )
    expect(ftPreview.ok).toBe(true)
    if (!ftPreview.ok) return
    expect(ftPreview.data.provider).toBe('firstrade')
    expect(ftPreview.data.sourceLabel).toBe('firstrade-2026.ofx')
    expect(ftPreview.data.newTransactionsCount).toBe(2)

    const ftCommit = await h.invoke<BrokerSyncCommitResult>(
      IPC_CHANNELS.BROKER_SYNC_COMMIT_PREVIEW,
      {
        previewToken: ftPreview.data.previewToken,
        selectedTxIndices: ftPreview.data.transactions.map((t) => t.index)
      }
    )
    expect(ftCommit.ok).toBe(true)
    if (!ftCommit.ok) return
    expect(ftCommit.data.importedTxCount).toBe(2)

    const nvdaPos = h.repos.portfolio
      .listPositions()
      .find((p) => p.accountId === separate.id && p.asset.symbol === 'NVDA')
    expect(nvdaPos?.quantityScaled).toBe(5 * QTY_SCALE)

    const ftSecond = await h.invoke<BrokerSyncPreviewResult>(
      IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW,
      {
        provider: 'firstrade',
        targetAccountId: separate.id,
        rawContent: SAMPLE_FIRSTRADE_OFX,
        fileName: 'firstrade-2026.ofx'
      }
    )
    expect(ftSecond.ok).toBe(true)
    if (!ftSecond.ok) return
    expect(ftSecond.data.newTransactionsCount).toBe(0)
    expect(ftSecond.data.duplicateTransactionsCount).toBe(2)
  })

  it('rejects stale preview tokens after a manual ledger write, invalidates previews on lock/profile switch, propagates proxy updates & verifies P2-05 modular refactors', async () => {
    const h = await createV140Harness()

    // 1. Fetch IBKR preview
    const preview1 = await h.invoke<BrokerSyncPreviewResult>(
      IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW,
      {
        provider: 'ibkr',
        targetAccountId: h.brokerAccount.id,
        rawContent: SAMPLE_IBKR_FLEX_XML,
        fileName: 'ibkr-stale-test.xml'
      }
    )
    expect(preview1.ok).toBe(true)
    if (!preview1.ok) return

    // 2. Perform a manual ledger write via IPC (bumps ledgerMutationRevision & invalidates broker previews!)
    const manualDeposit = await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
      eventType: 'DEPOSIT',
      eventDate: '2026-12-10',
      accountId: h.brokerAccount.id,
      assetId: null,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'USD'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'USD',
      txFxRateMicros: toFxMicros(7.25),
      note: 'Manual deposit invalidating broker preview'
    })
    expect(manualDeposit.ok).toBe(true)

    // 3. Attempting to commit the pre-mutation preview token MUST fail with INVALID_PREVIEW_TOKEN!
    const staleCommit = await h.invoke<BrokerSyncCommitResult>(
      IPC_CHANNELS.BROKER_SYNC_COMMIT_PREVIEW,
      {
        previewToken: preview1.data.previewToken,
        selectedTxIndices: [0]
      }
    )
    expect(staleCommit.ok).toBe(false)
    if (!staleCommit.ok) {
      expect(staleCommit.error).toBe('INVALID_PREVIEW_TOKEN')
    }

    // 4. Proxy update propagates to brokerSyncService session
    const proxyUpdate = await h.invoke(IPC_CHANNELS.APP_UPDATE_SETTINGS, {
      proxy: { mode: 'custom', protocol: 'http', host: '127.0.0.1', port: 7890 }
    })
    expect(proxyUpdate.ok).toBe(true)
    expect(h.brokerSessionMock.setProxy).toHaveBeenCalled()

    // 5. Locking the vault invalidates previews AND blocks all BROKER_SYNC_* channels
    const preview2 = await h.invoke<BrokerSyncPreviewResult>(
      IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW,
      {
        provider: 'ibkr',
        targetAccountId: h.brokerAccount.id,
        rawContent: SAMPLE_IBKR_FLEX_XML
      }
    )
    expect(preview2.ok).toBe(true)
    expect(h.brokerSyncService.getActivePreviewCount()).toBe(1)

    await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '246810' })
    const lockRes = await h.invoke(IPC_CHANNELS.SECURITY_LOCK)
    expect(lockRes.ok).toBe(true)
    expect(h.brokerSyncService.getActivePreviewCount()).toBe(0)

    const lockedStatus = await h.invoke(IPC_CHANNELS.BROKER_SYNC_GET_STATUS)
    expect(lockedStatus.ok).toBe(false)
    if (!lockedStatus.ok) {
      expect(lockedStatus.error).toBe('LOCKED')
    }

    // Unlock and verify profile switch also invalidates previews
    const unlockRes = await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '246810' })
    expect(unlockRes.ok).toBe(true)

    const preview3 = await h.invoke<BrokerSyncPreviewResult>(
      IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW,
      {
        provider: 'ibkr',
        targetAccountId: h.brokerAccount.id,
        rawContent: SAMPLE_IBKR_FLEX_XML
      }
    )
    expect(preview3.ok).toBe(true)
    expect(h.brokerSyncService.getActivePreviewCount()).toBe(1)

    const demoBlockedRes = await h.invoke(IPC_CHANNELS.APP_SWITCH_PROFILE, 'demo')
    expect(demoBlockedRes.ok).toBe(false)
    const switchRes = await h.invoke(IPC_CHANNELS.APP_SWITCH_PROFILE, 'real')
    expect(switchRes.ok).toBe(true)
    expect(h.brokerSyncService.getActivePreviewCount()).toBe(0)

    // 6. Verify P2-05 modular cleanups: portfolioRepo.getWatchlistNextActions -> watchlistRepoHelpers
    //    and mcpService re-exports from mcpToolMetadata
    const wlAdded = await h.invoke(IPC_CHANNELS.WATCHLIST_ADD, {
      market: 'US',
      symbol: 'GOOGL',
      name: 'Alphabet Inc',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us',
      targetBuyPriceScaled: toScaledPrice(180)
    })
    expect(wlAdded.ok).toBe(true)
    const nextActions = await h.invoke<WatchlistNextActionItem[]>(
      IPC_CHANNELS.WATCHLIST_GET_NEXT_ACTIONS
    )
    expect(nextActions.ok).toBe(true)
    if (nextActions.ok) {
      expect(Array.isArray(nextActions.data)).toBe(true)
      expect(nextActions.data.some((item) => item.symbol === 'GOOGL')).toBe(true)
    }

    expect(MCP_SUPPORTED_TOOLS.length).toBe(
      MCP_READ_ONLY_TOOLS.length +
        MCP_WRITE_TOOLS.length +
        MCP_DESTRUCTIVE_TOOLS.length +
        MCP_BROKER_TRADE_TOOLS.length
    )
    expect(getMcpToolCategory('get_portfolio_ratios')).toBe('read')
    expect(getMcpToolCategory('record_trade_event')).toBe('write')
    expect(getMcpToolCategory('destructive_delete_entity')).toBe('destructive')
    expect(Object.keys(MCP_TOOL_METADATA).length).toBe(MCP_SUPPORTED_TOOLS.length)
  })
})
