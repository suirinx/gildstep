import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { createRepositories, type DomainRepositories } from '../../src/main/db/repositories'
import {
  BROKER_PREVIEW_TTL_MS,
  BROKER_SYNC_ALLOWED_HOSTS,
  BROKER_SYNC_CONFIG_FILENAME,
  BrokerSyncError,
  BrokerSyncService,
  MAX_ACTIVE_BROKER_PREVIEWS,
  validateBrokerApiUrl,
  type BrokerFetchFn,
  type BrokerFetchResponseLike,
  type BrokerSyncSessionContext
} from '../../src/main/services/broker/brokerSyncService'
import type { SafeStorageLike } from '../../src/main/services/ocr/ocrService'
import { toFxMicros, toMinorUnits, toScaledQty } from '../../src/shared/engine/money'
import type { CurrencyCode, ProfileId } from '../../src/shared/types/domain'

const tempDirs: string[] = []
const enginesToClose: SqliteEngine[] = []

function makeTempDir(prefix = 'hf-v140-broker-'): string {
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

function makeResponse(
  body: string,
  options: { status?: number; headers?: Record<string, string> } = {}
): BrokerFetchResponseLike {
  const status = options.status ?? 200
  const headersMap = new Map<string, string>()
  for (const [k, v] of Object.entries(options.headers ?? {})) {
    headersMap.set(k.toLowerCase(), v)
  }
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => headersMap.get(name.toLowerCase()) ?? null
    },
    text: async () => body
  }
}

function createRealTestDb(options: {
  baseCurrency?: CurrencyCode
  profile?: ProfileId
  nowIso?: string
} = {}): {
  tmpDir: string
  securityDir: string
  engine: SqliteEngine
  repos: DomainRepositories
  accountId: string
} {
  const tmpDir = makeTempDir()
  const securityDir = path.join(tmpDir, 'security')
  fs.mkdirSync(securityDir, { recursive: true })
  const dbPath = path.join(tmpDir, 'gildstep.db')
  const engine = new SqliteEngine(dbPath)
  enginesToClose.push(engine)

  const profile = options.profile ?? 'real'
  const baseCurrency = options.baseCurrency ?? 'USD'
  const nowIso = options.nowIso ?? '2026-12-14T10:00:00.000Z'

  initializeFreshDatabase(engine, {
    profile,
    baseCurrency,
    nowIso
  })
  const repos = createRepositories(engine, {
    nowProvider: () => new Date(nowIso)
  })
  const groups = repos.portfolio.listGroups()
  const defaultGroup = groups.find((g) => g.scope === 'investment') ?? groups[0]
  const acct = repos.portfolio.upsertAccount({
    name: 'Global Broker Account',
    institution: 'Interactive Brokers',
    accountType: 'broker',
    defaultCurrency: baseCurrency,
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: defaultGroup.id
  })

  return {
    tmpDir,
    securityDir,
    engine,
    repos,
    accountId: acct.id
  }
}

afterEach(() => {
  while (enginesToClose.length > 0) {
    try {
      enginesToClose.pop()!.close()
    } catch {
      // ignore close errors
    }
  }
  while (tempDirs.length > 0) {
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
    } catch {
      // ignore cleanup errors
    }
  }
})

describe('v1.4.0 Main-Process Compliant Multi-Broker Read-Only Sync Service', () => {
  it('encrypts secrets via DPAPI safeStorage, never exposes raw secrets in getStatus() or disk JSON, and supports clearSecrets', () => {
    const tmpDir = makeTempDir()
    const securityDir = path.join(tmpDir, 'security')
    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true)
    })

    const ibkrSecret = 'IBKR-FLEX-TOKEN-987654321'
    const schwabClientId = 'SCHWAB-CLIENT-ID-XYZ'
    const schwabClientSecret = 'SCHWAB-CLIENT-SECRET-ABC'
    const schwabRefreshToken = 'SCHWAB-REFRESH-TOK-555'

    const status1 = service.updateConfig({
      provider: 'ibkr',
      targetAccountId: 'acc-ibkr',
      ibkrFlexToken: ibkrSecret,
      ibkrQueryId: '654321'
    })
    expect(status1.safeStorageAvailable).toBe(true)
    const ibkrStatus = status1.providers.find((p) => p.provider === 'ibkr')!
    expect(ibkrStatus.configured).toBe(true)
    expect(ibkrStatus.supportsApiSync).toBe(true)
    expect(ibkrStatus.hasTokenOrSecret).toBe(true)
    expect(ibkrStatus.ibkrQueryId).toBe('654321')
    expect(ibkrStatus.targetAccountId).toBe('acc-ibkr')

    const status2 = service.updateConfig({
      provider: 'schwab',
      targetAccountId: 'acc-schwab',
      schwabClientId,
      schwabClientSecret,
      schwabRefreshToken,
      schwabAccountHash: 'HASH-001'
    })
    const schwabStatus = status2.providers.find((p) => p.provider === 'schwab')!
    expect(schwabStatus.configured).toBe(true)
    expect(schwabStatus.hasTokenOrSecret).toBe(true)
    expect(schwabStatus.schwabAccountHash).toBe('HASH-001')

    // Zero raw secret exposure in status JSON
    const serializedStatus = JSON.stringify(service.getStatus())
    expect(serializedStatus).not.toContain(ibkrSecret)
    expect(serializedStatus).not.toContain(schwabClientId)
    expect(serializedStatus).not.toContain(schwabClientSecret)
    expect(serializedStatus).not.toContain(schwabRefreshToken)
    expect(serializedStatus).not.toContain('EncBase64')

    // Persisted file uses DPAPI encrypted base64 blobs — zero plaintext secrets on disk
    const configPath = path.join(securityDir, BROKER_SYNC_CONFIG_FILENAME)
    expect(fs.existsSync(configPath)).toBe(true)
    const rawOnDisk = fs.readFileSync(configPath, 'utf-8')
    expect(rawOnDisk).not.toContain(ibkrSecret)
    expect(rawOnDisk).not.toContain(schwabClientId)
    expect(rawOnDisk).not.toContain(schwabClientSecret)
    expect(rawOnDisk).not.toContain(schwabRefreshToken)
    const parsedDisk = JSON.parse(rawOnDisk) as {
      providers: { ibkr: { ibkrFlexTokenEncBase64: string | null } }
    }
    expect(typeof parsedDisk.providers.ibkr.ibkrFlexTokenEncBase64).toBe('string')
    expect(
      Buffer.from(parsedDisk.providers.ibkr.ibkrFlexTokenEncBase64!, 'base64').toString('utf-8')
    ).toBe(`dpapi-enc::${ibkrSecret}`)

    // clearSecrets wipes encrypted blobs while keeping non-secret queryId/accountHash
    const clearedIbkr = service.updateConfig({ provider: 'ibkr', clearSecrets: true })
    const ibkrAfterClear = clearedIbkr.providers.find((p) => p.provider === 'ibkr')!
    expect(ibkrAfterClear.hasTokenOrSecret).toBe(false)
    expect(ibkrAfterClear.configured).toBe(false)
    expect(ibkrAfterClear.ibkrQueryId).toBe('654321')

    const clearedSchwab = service.updateConfig({ provider: 'schwab', clearSecrets: true })
    const schwabAfterClear = clearedSchwab.providers.find((p) => p.provider === 'schwab')!
    expect(schwabAfterClear.hasTokenOrSecret).toBe(false)
    expect(schwabAfterClear.configured).toBe(false)
    expect(schwabAfterClear.schwabAccountHash).toBe('HASH-001')
  })

  it('fails closed with SAFE_STORAGE_UNAVAILABLE and never writes plaintext secrets when safeStorage is unavailable', () => {
    const tmpDir = makeTempDir()
    const securityDir = path.join(tmpDir, 'security')
    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(false)
    })

    expect(service.getStatus().safeStorageAvailable).toBe(false)

    try {
      service.updateConfig({
        provider: 'ibkr',
        ibkrFlexToken: 'SHOULD-NEVER-BE-WRITTEN',
        ibkrQueryId: '12345'
      })
      expect.fail('Expected SAFE_STORAGE_UNAVAILABLE error')
    } catch (err) {
      expect(err).toBeInstanceOf(BrokerSyncError)
      expect((err as BrokerSyncError).code).toBe('SAFE_STORAGE_UNAVAILABLE')
    }

    try {
      service.updateConfig({
        provider: 'schwab',
        schwabClientSecret: 'ALSO-NEVER-WRITTEN'
      })
      expect.fail('Expected SAFE_STORAGE_UNAVAILABLE error')
    } catch (err) {
      expect(err).toBeInstanceOf(BrokerSyncError)
      expect((err as BrokerSyncError).code).toBe('SAFE_STORAGE_UNAVAILABLE')
    }

    const configPath = path.join(securityDir, BROKER_SYNC_CONFIG_FILENAME)
    expect(fs.existsSync(configPath)).toBe(false)

    // Non-secret Firstrade drop-folder update does not require safeStorage
    const ftStatus = service.updateConfig({
      provider: 'firstrade',
      firstradeDropFolderPath: path.join(tmpDir, 'exports')
    })
    expect(ftStatus.providers.find((p) => p.provider === 'firstrade')?.configured).toBe(true)
    expect(fs.readFileSync(configPath, 'utf-8')).not.toContain('SHOULD-NEVER-BE-WRITTEN')
  })

  it('enforces strict HTTPS host allowlist and blocks HTTP, URL credentials, custom ports, untrusted redirects, and untrusted IBKR <Url>', async () => {
    expect(BROKER_SYNC_ALLOWED_HOSTS.has('ndcdyn.interactivebrokers.com')).toBe(true)
    expect(BROKER_SYNC_ALLOWED_HOSTS.has('gdcdyn.interactivebrokers.com')).toBe(true)
    expect(BROKER_SYNC_ALLOWED_HOSTS.has('api.schwabapi.com')).toBe(true)
    expect(BROKER_SYNC_ALLOWED_HOSTS.size).toBe(3)

    // Allowed URLs pass
    expect(
      validateBrokerApiUrl('https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest').hostname
    ).toBe('ndcdyn.interactivebrokers.com')
    expect(validateBrokerApiUrl('https://api.schwabapi.com/v1/oauth/token').hostname).toBe(
      'api.schwabapi.com'
    )

    // Disallowed URLs fail with SSRF_BLOCKED
    const blockedUrls = [
      'http://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest',
      'https://user:pass@api.schwabapi.com/v1/oauth/token',
      'https://api.schwabapi.com:8443/v1/oauth/token',
      'https://evil.example.com/trader/v1/accounts',
      'https://169.254.169.254/latest/meta-data/',
      'https://127.0.0.1/AccountManagement/FlexWebService/SendRequest',
      'https://api.schwabapi.com.evil.com/v1/oauth/token'
    ]
    for (const bad of blockedUrls) {
      expect(() => validateBrokerApiUrl(bad)).toThrowError(BrokerSyncError)
      try {
        validateBrokerApiUrl(bad)
      } catch (err) {
        expect((err as BrokerSyncError).code).toBe('SSRF_BLOCKED')
      }
    }

    // Runtime redirect to untrusted host blocked
    const { securityDir, engine, repos, accountId } = createRealTestDb()
    const ctx: BrokerSyncSessionContext = {
      profile: 'real',
      ledgerGeneration: 1,
      ledgerMutationRevision: 1
    }

    const redirectService = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true),
      fetchImpl: async () =>
        makeResponse('', { status: 302, headers: { Location: 'https://evil.attacker.test/steal' } })
    })
    redirectService.updateConfig({
      provider: 'ibkr',
      ibkrFlexToken: 'tok-123',
      ibkrQueryId: 'qry-1'
    })

    await expect(
      redirectService.fetchPreview(repos, engine, { provider: 'ibkr', targetAccountId: accountId }, ctx)
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })

    // Malicious <Url> inside IBKR SendRequest XML blocked before second fetch is attempted
    let callCount = 0
    const maliciousUrlService = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true),
      fetchImpl: async () => {
        callCount += 1
        return makeResponse(
          `<FlexStatementResponse><Status>Success</Status><ReferenceCode>REF-1</ReferenceCode><Url>https://evil.attacker.test/collect</Url></FlexStatementResponse>`
        )
      }
    })
    await expect(
      maliciousUrlService.fetchPreview(repos, engine, { provider: 'ibkr', targetAccountId: accountId }, ctx)
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })
    expect(callCount).toBe(1)
  })

  it('executes IBKR Flex 2-step SendRequest -> 1019 retry -> GetStatement XML -> reconciliation preview -> atomic SQLite commit & 2nd-run deduplication', async () => {
    const fixedNow = new Date('2026-12-14T10:00:00.000Z')
    const { securityDir, engine, repos, accountId } = createRealTestDb({
      baseCurrency: 'USD',
      nowIso: fixedNow.toISOString()
    })

    const flexXml = `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse queryName="Gildstep" type="AF">
  <FlexStatements count="1">
    <FlexStatement accountId="U1234567" fromDate="20261201" toDate="20261214">
      <OpenPositions>
        <OpenPosition symbol="AAPL" description="APPLE INC" assetCategory="STK" currency="USD" listingExchange="NASDAQ" position="10" costBasisPrice="180.10" markPrice="195.00" positionValue="1950.00" levelOfDetail="SUMMARY" />
      </OpenPositions>
      <Trades>
        <Trade tradeID="IB-T-1001" symbol="AAPL" description="APPLE INC" assetCategory="STK" currency="USD" listingExchange="NASDAQ" tradeDate="20261210" buySell="BUY" quantity="10" tradePrice="180.00" proceeds="-1800.00" ibCommission="-1.00" netCash="-1801.00" />
      </Trades>
      <CashTransactions>
        <CashTransaction transactionID="IB-C-2001" type="Deposits/Withdrawals" currency="USD" dateTime="20261209" amount="5000.00" description="Wire Deposit" />
        <CashTransaction transactionID="IB-C-2002" type="Dividends" symbol="AAPL" currency="USD" dateTime="20261212" amount="25.00" description="AAPL Cash Dividend" />
        <CashTransaction transactionID="IB-C-2003" type="Withholding Tax" symbol="AAPL" currency="USD" dateTime="20261212" amount="-3.75" description="AAPL US Tax" />
      </CashTransactions>
      <CashReport>
        <CashReportCurrency currency="BASE_SUMMARY" endingCash="3220.25" />
        <CashReportCurrency currency="USD" endingCash="3220.25" />
      </CashReport>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`

    const fetchedUrls: string[] = []
    const sleepCalls: number[] = []
    let getStmtAttempts = 0

    const fetchImpl: BrokerFetchFn = async (url) => {
      fetchedUrls.push(url)
      if (url.includes('/SendRequest')) {
        return makeResponse(
          `<FlexStatementResponse timestamp="20261214">
             <Status>Success</Status>
             <ReferenceCode>REF-9901</ReferenceCode>
             <Url>https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement</Url>
           </FlexStatementResponse>`
        )
      }
      if (url.includes('/GetStatement')) {
        getStmtAttempts += 1
        if (getStmtAttempts <= 2) {
          return makeResponse(
            `<FlexStatementResponse>
               <Status>Warn</Status>
               <ErrorCode>1019</ErrorCode>
               <ErrorMessage>Statement generation in progress. Please try again shortly.</ErrorMessage>
             </FlexStatementResponse>`
          )
        }
        return makeResponse(flexXml)
      }
      return makeResponse('not found', { status: 404 })
    }

    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true),
      fetchImpl,
      nowProvider: () => fixedNow,
      sleepImpl: async (ms) => {
        sleepCalls.push(ms)
      }
    })

    service.updateConfig({
      provider: 'ibkr',
      targetAccountId: accountId,
      ibkrFlexToken: 'MY-IBKR-TOKEN',
      ibkrQueryId: '888111'
    })

    const ctx1: BrokerSyncSessionContext = {
      profile: 'real',
      ledgerGeneration: 1,
      ledgerMutationRevision: 1
    }

    const preview1 = await service.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: accountId },
      ctx1
    )

    expect(getStmtAttempts).toBe(3) // initial + 2 retries on 1019
    expect(sleepCalls.length).toBe(2)
    expect(fetchedUrls[0]).toContain('https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest')
    expect(fetchedUrls[1]).toContain('https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement')
    expect(fetchedUrls[1]).toContain('q=REF-9901')

    expect(preview1.provider).toBe('ibkr')
    expect(preview1.totalTransactionsParsed).toBe(4)
    expect(preview1.newTransactionsCount).toBe(4)
    expect(preview1.duplicateTransactionsCount).toBe(0)
    expect(preview1.positionDiffs).toHaveLength(1)
    expect(preview1.positionDiffs[0]).toMatchObject({
      symbol: 'AAPL',
      market: 'US',
      brokerQuantityScaled: toScaledQty(10),
      localQuantityScaled: 0,
      status: 'missing_locally'
    })
    expect(preview1.cashDiffs).toHaveLength(1)
    expect(preview1.cashDiffs[0]).toMatchObject({
      currency: 'USD',
      brokerBalanceMinor: toMinorUnits('3220.25', 'USD'),
      localBalanceMinor: 0,
      status: 'mismatch'
    })

    // Commit all 4 transactions + cash calibration in a single atomic SQLite transaction
    const commitRes = service.commitPreview(
      repos,
      engine,
      {
        previewToken: preview1.previewToken,
        selectedTxIndices: [0, 1, 2, 3],
        applyCashCalibration: true
      },
      ctx1
    )

    expect(commitRes.provider).toBe('ibkr')
    expect(commitRes.targetAccountId).toBe(accountId)
    expect(commitRes.importedTxCount).toBe(4)
    expect(commitRes.skippedCount).toBe(0)
    // Cash math: +5000 - 1801 (BUY + comm) + 25 (DIV) - 3.75 (TAX) = 3220.25 -> exact match, no checkpoint needed
    expect(commitRes.calibratedCurrencies).toEqual([])
    expect(commitRes.syncedAt).toBe(fixedNow.toISOString())

    // Verify SQLite state: AAPL position = 10 shares, USD cash = $3,220.25, DIVIDEND_TAX_ADJUSTMENT linked
    const positions = repos.portfolio.listPositions().filter((p) => p.accountId === accountId)
    expect(positions).toHaveLength(1)
    expect(positions[0].asset.symbol).toBe('AAPL')
    expect(positions[0].quantityScaled).toBe(toScaledQty(10))

    const cashBalances = repos.portfolio.listCashBalances().filter((c) => c.accountId === accountId)
    expect(cashBalances).toHaveLength(1)
    expect(cashBalances[0].totalMinor).toBe(toMinorUnits('3220.25', 'USD'))

    const taxAdjRow = engine.get<{ event_type: string; related_event_id: string | null }>(
      "SELECT event_type, related_event_id FROM ledger_events WHERE event_type = 'DIVIDEND_TAX_ADJUSTMENT'"
    )
    expect(taxAdjRow).toBeTruthy()
    expect(taxAdjRow?.related_event_id).toBeTruthy()

    const updatedStatus = service.getStatus().providers.find((p) => p.provider === 'ibkr')!
    expect(updatedStatus.lastSyncedAt).toBe(fixedNow.toISOString())
    expect(updatedStatus.lastSyncSummary).toContain('Imported 4')

    // 2nd sync run: all 4 transactions detected as duplicates, position & cash diffs now matched!
    getStmtAttempts = 2 // immediate XML on 2nd run
    const ctx2: BrokerSyncSessionContext = {
      profile: 'real',
      ledgerGeneration: 2,
      ledgerMutationRevision: 2
    }
    const preview2 = await service.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: accountId },
      ctx2
    )
    expect(preview2.totalTransactionsParsed).toBe(4)
    expect(preview2.newTransactionsCount).toBe(0)
    expect(preview2.duplicateTransactionsCount).toBe(4)
    expect(preview2.transactions.every((t) => t.duplicate && !t.selectedByDefault)).toBe(true)
    expect(preview2.positionDiffs[0].status).toBe('matched')
    expect(preview2.cashDiffs[0].status).toBe('matched')
  })

  it('aborts IBKR Flex fetch cleanly after exhausting 3 retries on ErrorCode 1019 without leaking the Flex token', async () => {
    const { securityDir, engine, repos, accountId } = createRealTestDb()
    const sleepCalls: number[] = []
    const secretToken = 'ULTRA-SECRET-FLEX-TOKEN'

    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true),
      sleepImpl: async (ms) => {
        sleepCalls.push(ms)
      },
      fetchImpl: async (url) => {
        if (url.includes('/SendRequest')) {
          return makeResponse(
            '<FlexStatementResponse><Status>Success</Status><ReferenceCode>REF-STUCK</ReferenceCode></FlexStatementResponse>'
          )
        }
        return makeResponse(
          '<FlexStatementResponse><Status>Fail</Status><ErrorCode>1019</ErrorCode><ErrorMessage>Still building</ErrorMessage></FlexStatementResponse>'
        )
      }
    })

    service.updateConfig({
      provider: 'ibkr',
      ibkrFlexToken: secretToken,
      ibkrQueryId: '101900'
    })

    try {
      await service.fetchPreview(
        repos,
        engine,
        { provider: 'ibkr', targetAccountId: accountId },
        { profile: 'real', ledgerGeneration: 1, ledgerMutationRevision: 1 }
      )
      expect.fail('Expected BROKER_API_ERROR after 3 retries')
    } catch (err) {
      expect(err).toBeInstanceOf(BrokerSyncError)
      expect((err as BrokerSyncError).code).toBe('BROKER_API_ERROR')
      expect((err as BrokerSyncError).message).toContain('1019')
      expect((err as BrokerSyncError).message).not.toContain(secretToken)
    }
    expect(sleepCalls).toHaveLength(3)
  })

  it('builds Charles Schwab OAuth2 URL strictly for 127.0.0.1/localhost HTTPS and rejects external or HTTP redirect URIs', () => {
    const tmpDir = makeTempDir()
    const service = new BrokerSyncService({
      securityDir: path.join(tmpDir, 'security'),
      safeStorage: createMockSafeStorage(true)
    })

    // Requires configured schwabClientId
    expect(() => service.buildSchwabAuthUrl()).toThrowError(BrokerSyncError)
    try {
      service.buildSchwabAuthUrl()
    } catch (err) {
      expect((err as BrokerSyncError).code).toBe('BROKER_NOT_CONFIGURED')
    }

    service.updateConfig({
      provider: 'schwab',
      schwabClientId: 'my-schwab-app-id'
    })

    // Default redirectUri = https://127.0.0.1:8182/callback
    const defaultRes = service.buildSchwabAuthUrl()
    expect(defaultRes.redirectUri).toBe('https://127.0.0.1:8182/callback')
    expect(defaultRes.state).toBeTruthy()
    const parsedDefault = new URL(defaultRes.authUrl)
    expect(parsedDefault.origin).toBe('https://api.schwabapi.com')
    expect(parsedDefault.pathname).toBe('/v1/oauth/authorize')
    expect(parsedDefault.searchParams.get('response_type')).toBe('code')
    expect(parsedDefault.searchParams.get('client_id')).toBe('my-schwab-app-id')
    expect(parsedDefault.searchParams.get('redirect_uri')).toBe('https://127.0.0.1:8182/callback')

    // Localhost HTTPS accepted
    const localhostRes = service.buildSchwabAuthUrl({
      redirectUri: 'https://localhost:9443/oauth/callback'
    })
    expect(localhostRes.redirectUri).toBe('https://localhost:9443/oauth/callback')

    // External host, plain HTTP, or embedded credentials rejected
    const badRedirects = [
      'https://evil.example.com/callback',
      'http://127.0.0.1:8182/callback',
      'http://localhost:8182/callback',
      'https://user:pass@127.0.0.1:8182/callback',
      'https://192.168.1.50:8182/callback'
    ]
    for (const badUri of badRedirects) {
      expect(() => service.buildSchwabAuthUrl({ redirectUri: badUri })).toThrowError(
        BrokerSyncError
      )
      try {
        service.buildSchwabAuthUrl({ redirectUri: badUri })
      } catch (err) {
        expect((err as BrokerSyncError).code).toBe('VALIDATION_ERROR')
      }
    }
  })

  it('refreshes Charles Schwab OAuth2 tokens via Basic Auth, persists rotated tokens encrypted via DPAPI, and fetches read-only positions & 60-day transactions', async () => {
    const fixedNow = new Date('2026-12-14T12:00:00.000Z')
    const { securityDir, engine, repos, accountId } = createRealTestDb({
      baseCurrency: 'USD',
      nowIso: fixedNow.toISOString()
    })

    const calls: Array<{ url: string; method: string; authHeader: string | undefined; body?: string }> = []

    const fetchImpl: BrokerFetchFn = async (url, init) => {
      calls.push({
        url,
        method: init.method,
        authHeader: init.headers?.Authorization,
        body: init.body
      })

      if (url === 'https://api.schwabapi.com/v1/oauth/token') {
        return makeResponse(
          JSON.stringify({
            access_token: 'schwab-fresh-access-token',
            refresh_token: 'schwab-rotated-refresh-token',
            expires_in: 1800,
            token_type: 'Bearer'
          })
        )
      }

      if (url === 'https://api.schwabapi.com/trader/v1/accounts/accountNumbers') {
        return makeResponse(
          JSON.stringify([
            {
              accountNumber: '11223344',
              hashValue: 'SCHWAB_HASH_XYZ'
            }
          ])
        )
      }

      if (url === 'https://api.schwabapi.com/trader/v1/accounts?fields=positions') {
        return makeResponse(
          JSON.stringify([
            {
              hashValue: 'SCHWAB_HASH_XYZ',
              securitiesAccount: {
                accountNumber: '11223344',
                currentBalances: {
                  currency: 'USD',
                  cashBalance: 4500.5
                },
                positions: [
                  {
                    longQuantity: 5,
                    averagePrice: 410.0,
                    marketValue: 2150.0,
                    instrument: {
                      assetType: 'EQUITY',
                      symbol: 'MSFT',
                      description: 'MICROSOFT CORP',
                      currency: 'USD',
                      closingPrice: 430.0
                    }
                  }
                ]
              }
            }
          ])
        )
      }

      if (url.startsWith('https://api.schwabapi.com/trader/v1/accounts/SCHWAB_HASH_XYZ/transactions')) {
        return makeResponse(
          JSON.stringify([
            {
              activityId: 90001,
              type: 'TRADE',
              tradeDate: '2026-12-05T15:30:00+0000',
              description: 'BUY MSFT',
              netAmount: -2050.0,
              currency: 'USD',
              transferItems: [
                {
                  amount: 5,
                  price: 410.0,
                  cost: -2050.0,
                  positionEffect: 'OPENING',
                  instrument: {
                    assetType: 'EQUITY',
                    symbol: 'MSFT',
                    description: 'MICROSOFT CORP'
                  }
                }
              ]
            },
            {
              activityId: 90002,
              type: 'DIVIDEND_OR_INTEREST',
              tradeDate: '2026-12-10T10:00:00+0000',
              description: 'CASH DIVIDEND MSFT',
              netAmount: 15.0,
              currency: 'USD',
              transferItems: [
                {
                  instrument: {
                    assetType: 'EQUITY',
                    symbol: 'MSFT',
                    description: 'MICROSOFT CORP'
                  }
                }
              ]
            }
          ])
        )
      }

      return makeResponse('unexpected url', { status: 404 })
    }

    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true),
      fetchImpl,
      nowProvider: () => fixedNow
    })

    service.updateConfig({
      provider: 'schwab',
      targetAccountId: accountId,
      schwabClientId: 'schwab-cid',
      schwabClientSecret: 'schwab-csec',
      schwabRefreshToken: 'schwab-initial-refresh',
      schwabAccountHash: 'SCHWAB_HASH_XYZ'
    })

    const ctx: BrokerSyncSessionContext = {
      profile: 'real',
      ledgerGeneration: 1,
      ledgerMutationRevision: 1
    }

    const preview = await service.fetchPreview(
      repos,
      engine,
      { provider: 'schwab', targetAccountId: accountId },
      ctx
    )

    // Verify OAuth Basic Auth refresh + Bearer accountNumbers + Bearer accounts + Bearer 60-day transactions
    expect(calls).toHaveLength(4)
    expect(calls[0].method).toBe('POST')
    expect(calls[0].authHeader).toBe(
      `Basic ${Buffer.from('schwab-cid:schwab-csec', 'utf-8').toString('base64')}`
    )
    expect(calls[0].body).toContain('grant_type=refresh_token')
    expect(calls[0].body).toContain('refresh_token=schwab-initial-refresh')
    expect(calls[1].url).toBe('https://api.schwabapi.com/trader/v1/accounts/accountNumbers')
    expect(calls[1].authHeader).toBe('Bearer schwab-fresh-access-token')
    expect(calls[2].url).toBe('https://api.schwabapi.com/trader/v1/accounts?fields=positions')
    expect(calls[2].authHeader).toBe('Bearer schwab-fresh-access-token')
    expect(calls[3].authHeader).toBe('Bearer schwab-fresh-access-token')
    const txQueryUrl = new URL(calls[3].url)
    expect(txQueryUrl.searchParams.get('endDate')).toBe('2026-12-14T12:00:00.000Z')
    expect(txQueryUrl.searchParams.get('startDate')).toBe('2026-10-15T12:00:00.000Z')

    // Rotated tokens persisted encrypted via DPAPI, zero plaintext on disk or in status
    const schwabStatus = service.getStatus().providers.find((p) => p.provider === 'schwab')!
    expect(schwabStatus.schwabTokenExpiresAt).toBe('2026-12-14T12:30:00.000Z')
    const diskText = fs.readFileSync(path.join(securityDir, BROKER_SYNC_CONFIG_FILENAME), 'utf-8')
    expect(diskText).not.toContain('schwab-fresh-access-token')
    expect(diskText).not.toContain('schwab-rotated-refresh-token')

    // Preview & commit check (including cash calibration to $4,500.50!)
    expect(preview.totalTransactionsParsed).toBe(2)
    expect(preview.positionDiffs[0]).toMatchObject({
      symbol: 'MSFT',
      brokerQuantityScaled: toScaledQty(5),
      status: 'missing_locally'
    })
    expect(preview.cashDiffs[0]).toMatchObject({
      currency: 'USD',
      brokerBalanceMinor: toMinorUnits('4500.50', 'USD'),
      status: 'mismatch'
    })

    const committed = service.commitPreview(
      repos,
      engine,
      {
        previewToken: preview.previewToken,
        selectedTxIndices: [0, 1],
        applyCashCalibration: true
      },
      ctx
    )
    expect(committed.importedTxCount).toBe(2)
    expect(committed.calibratedCurrencies).toEqual(['USD'])

    const cashAfter = repos.portfolio.listCashBalances().find((c) => c.accountId === accountId)!
    expect(cashAfter.totalMinor).toBe(toMinorUnits('4500.50', 'USD'))
  })

  it('auto-refreshes Schwab access token once when an existing manual access token returns HTTP 401', async () => {
    const { securityDir, engine, repos, accountId } = createRealTestDb({ baseCurrency: 'USD' })
    let accountsCalls = 0
    let refreshCalls = 0

    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true),
      fetchImpl: async (url) => {
        if (url === 'https://api.schwabapi.com/v1/oauth/token') {
          refreshCalls += 1
          return makeResponse(JSON.stringify({ access_token: 'refreshed-tok', expires_in: 1800 }))
        }
        if (url.includes('/trader/v1/accounts?fields=positions')) {
          accountsCalls += 1
          if (accountsCalls === 1) {
            return makeResponse('unauthorized', { status: 401 })
          }
          return makeResponse(
            JSON.stringify([
              {
                hashValue: 'H1',
                securitiesAccount: {
                  currentBalances: { currency: 'USD', cashBalance: 100.0 },
                  positions: []
                }
              }
            ])
          )
        }
        return makeResponse('[]')
      }
    })

    service.updateConfig({
      provider: 'schwab',
      schwabClientId: 'cid',
      schwabClientSecret: 'csec',
      schwabRefreshToken: 'rtok',
      schwabAccessToken: 'stale-manual-tok',
      schwabAccountHash: 'H1'
    })

    const preview = await service.fetchPreview(
      repos,
      engine,
      { provider: 'schwab', targetAccountId: accountId },
      { profile: 'real', ledgerGeneration: 1, ledgerMutationRevision: 1 }
    )
    expect(refreshCalls).toBe(1)
    expect(accountsCalls).toBe(2)
    expect(preview.cashDiffs[0].brokerBalanceMinor).toBe(toMinorUnits('100.00', 'USD'))
  })

  it('rejects official API sync for Firstrade with clear zero-API compliance message', async () => {
    const { securityDir, engine, repos, accountId } = createRealTestDb()
    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true)
    })

    await expect(
      service.fetchPreview(
        repos,
        engine,
        { provider: 'firstrade', targetAccountId: accountId },
        { profile: 'real', ledgerGeneration: 1, ledgerMutationRevision: 1 }
      )
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED_PROVIDER_API'
    })
  })

  it('scans Firstrade drop folder ignoring symlinks and picking the most recently modified regular CSV/OFX file, then commits atomically', async () => {
    const fixedNow = new Date('2026-12-14T14:00:00.000Z')
    const { tmpDir, securityDir, engine, repos, accountId } = createRealTestDb({
      baseCurrency: 'USD',
      nowIso: fixedNow.toISOString()
    })

    const dropDir = path.join(tmpDir, 'firstrade-drop')
    const outsideDir = path.join(tmpDir, 'outside')
    fs.mkdirSync(dropDir, { recursive: true })
    fs.mkdirSync(outsideDir, { recursive: true })

    // 1. Older CSV file
    const olderCsvPath = path.join(dropDir, 'ft-older.csv')
    fs.writeFileSync(
      olderCsvPath,
      `Symbol,Quantity,Price,Action,Description,TradeDate,SettledDate,Interest,Amount,Commission,Fee,CUSIP,RecordType
OLD,1,10.00,BUY,OLD CORP,2026-11-01,2026-11-02,0,-10.00,0,0,000000001,Trade`,
      'utf-8'
    )
    fs.utimesSync(olderCsvPath, new Date('2026-12-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'))

    // 2. Newer regular OFX file (should be picked!)
    const newerOfxPath = path.join(dropDir, 'ft-latest.ofx')
    const ofxContent = `OFXHEADER:100
<OFX>
<INVSTMTMSGSRSV1>
<INVSTMTTRNRS>
<INVSTMTRS>
<CURDEF>USD
<INVTRANLIST>
<BUYSTOCK>
<INVBUY>
<INVTRAN>
<FITID>FT-OFX-101
<DTTRADE>20261211120000[-5:EST]
<MEMO>Buy VOO
</INVTRAN>
<SECID><UNIQUEID>922908363<UNIQUEIDTYPE>CUSIP</SECID>
<UNITS>4
<UNITPRICE>525.00
<COMMISSION>0
<FEES>0
<TOTAL>-2100.00
</INVBUY>
</BUYSTOCK>
<INCOME>
<INVTRAN>
<FITID>FT-OFX-102
<DTTRADE>20261212120000[-5:EST]
<MEMO>VOO Dividend
</INVTRAN>
<SECID><UNIQUEID>922908363<UNIQUEIDTYPE>CUSIP</SECID>
<INCOMETYPE>DIV
<TOTAL>12.40
</INCOME>
</INVTRANLIST>
<INVPOSLIST>
<POSSTOCK>
<INVPOS>
<SECID><UNIQUEID>922908363<UNIQUEIDTYPE>CUSIP</SECID>
<UNITS>4
<UNITPRICE>530.00
<MKTVAL>2120.00
</INVPOS>
</POSSTOCK>
</INVPOSLIST>
<INVBAL>
<AVAILCASH>1850.00
</INVBAL>
</INVSTMTRS>
</INVSTMTTRNRS>
</INVSTMTMSGSRSV1>
<SECLISTMSGSRSV1>
<SECLIST>
<STOCKINFO>
<SECINFO>
<SECID><UNIQUEID>922908363<UNIQUEIDTYPE>CUSIP</SECID>
<SECNAME>VANGUARD S&amp;P 500 ETF
<TICKER>VOO
</SECINFO>
</STOCKINFO>
</SECLIST>
</SECLISTMSGSRSV1>
</OFX>`
    fs.writeFileSync(newerOfxPath, ofxContent, 'utf-8')
    fs.utimesSync(newerOfxPath, new Date('2026-12-13T12:00:00Z'), new Date('2026-12-13T12:00:00Z'))

    // 3. Even newer non-matching .txt file (must be ignored)
    const ignoredTxtPath = path.join(dropDir, 'readme.txt')
    fs.writeFileSync(ignoredTxtPath, 'ignore me', 'utf-8')

    // 4. Even newer symlink pointing outside (MUST be ignored!)
    const evilTarget = path.join(outsideDir, 'evil.csv')
    fs.writeFileSync(
      evilTarget,
      `Symbol,Quantity,Price,Action,Description,TradeDate,SettledDate,Interest,Amount,Commission,Fee,CUSIP,RecordType
EVIL,99,1.00,BUY,EVIL SYMLINK,2026-12-14,2026-12-14,0,-99.00,0,0,999999999,Trade`,
      'utf-8'
    )
    const symlinkPath = path.join(dropDir, 'newest-symlink.csv')
    let symlinkCreated = false
    try {
      fs.symlinkSync(evilTarget, symlinkPath, 'file')
      symlinkCreated = true
    } catch {
      // On Windows without Developer Mode / SeCreateSymbolicLinkPrivilege, test directory junction fallback too
      const dirTarget = path.join(outsideDir, 'dir-link')
      fs.mkdirSync(dirTarget, { recursive: true })
      fs.symlinkSync(dirTarget, symlinkPath, 'junction')
      symlinkCreated = true
    }
    expect(symlinkCreated).toBe(true)

    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true),
      nowProvider: () => fixedNow
    })
    service.updateConfig({
      provider: 'firstrade',
      targetAccountId: accountId,
      firstradeDropFolderPath: dropDir
    })

    const ctx: BrokerSyncSessionContext = {
      profile: 'real',
      ledgerGeneration: 1,
      ledgerMutationRevision: 1
    }

    const preview = await service.fetchPreview(
      repos,
      engine,
      { provider: 'firstrade', targetAccountId: accountId, scanDropFolder: true },
      ctx
    )

    expect(preview.provider).toBe('firstrade')
    expect(preview.sourceLabel).toBe('ft-latest.ofx')
    expect(preview.totalTransactionsParsed).toBe(2)
    expect(preview.transactions.map((t) => t.tx.symbol)).toEqual(['VOO', 'VOO'])
    expect(preview.positionDiffs[0]).toMatchObject({
      symbol: 'VOO',
      brokerQuantityScaled: toScaledQty(4),
      status: 'missing_locally'
    })

    const commitRes = service.commitPreview(
      repos,
      engine,
      {
        previewToken: preview.previewToken,
        selectedTxIndices: [0, 1],
        applyCashCalibration: true
      },
      ctx
    )
    expect(commitRes.importedTxCount).toBe(2)
    expect(commitRes.calibratedCurrencies).toEqual(['USD'])

    const positions = repos.portfolio.listPositions().filter((p) => p.accountId === accountId)
    expect(positions).toHaveLength(1)
    expect(positions[0].asset.symbol).toBe('VOO')
    expect(positions[0].quantityScaled).toBe(toScaledQty(4))

    const cash = repos.portfolio.listCashBalances().find((c) => c.accountId === accountId)!
    expect(cash.totalMinor).toBe(toMinorUnits('1850.00', 'USD'))
  })

  it('supports raw-text / file preview mode for all 3 brokers (IBKR, Schwab, Firstrade)', async () => {
    const { securityDir, engine, repos, accountId } = createRealTestDb({ baseCurrency: 'USD' })
    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true)
    })
    const ctx: BrokerSyncSessionContext = {
      profile: 'real',
      ledgerGeneration: 1,
      ledgerMutationRevision: 1
    }

    const schwabCsv = `Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount
"12/01/2026 as of 11/30/2026",Buy,AAPL,APPLE INC,2,$200.00,$0.00,($400.00)
12/05/2026,Cash Dividend,AAPL,APPLE INC,,,$0.00,$5.50`
    const schwabPreview = await service.fetchPreview(
      repos,
      engine,
      {
        provider: 'schwab',
        targetAccountId: accountId,
        rawContent: schwabCsv,
        fileName: 'schwab-tx.csv'
      },
      ctx
    )
    expect(schwabPreview.sourceLabel).toBe('schwab-tx.csv')
    expect(schwabPreview.totalTransactionsParsed).toBe(2)
    expect(schwabPreview.transactions[0].tx.eventDate).toBe('2026-11-30')

    const ibkrCsv = `Symbol,Date/Time,Quantity,T. Price,Proceeds,Comm/Fee,Currency
MSFT,2026-12-03,3,420.00,-1260.00,-1.00,USD`
    const ibkrPreview = await service.fetchPreview(
      repos,
      engine,
      {
        provider: 'ibkr',
        targetAccountId: accountId,
        rawContent: ibkrCsv,
        fileName: 'ibkr-trades.csv'
      },
      ctx
    )
    expect(ibkrPreview.totalTransactionsParsed).toBe(1)
    expect(ibkrPreview.transactions[0].tx.symbol).toBe('MSFT')

    const firstradeCsv = `Symbol,Quantity,Price,Action,Description,TradeDate,SettledDate,Interest,Amount,Commission,Fee,CUSIP,RecordType
QQQ,2,500.00,BUY,INVESCO QQQ,2026-12-04,2026-12-05,0,-1000.00,0,0,46090E103,Trade`
    const ftPreview = await service.fetchPreview(
      repos,
      engine,
      {
        provider: 'firstrade',
        targetAccountId: accountId,
        rawContent: firstradeCsv,
        fileName: 'firstrade-history.csv'
      },
      ctx
    )
    expect(ftPreview.totalTransactionsParsed).toBe(1)
    expect(ftPreview.transactions[0].tx.symbol).toBe('QQQ')
  })

  it('rejects stale previewToken on ledgerMutationRevision bump, profile change, ledgerGeneration change, TTL expiry, replay, and invalidatePreviews()', async () => {
    let nowMs = Date.parse('2026-12-14T10:00:00.000Z')
    const { securityDir, engine, repos, accountId } = createRealTestDb({
      baseCurrency: 'USD',
      nowIso: new Date(nowMs).toISOString()
    })

    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true),
      nowProvider: () => new Date(nowMs)
    })

    const sampleCsv = `Symbol,Quantity,Price,Action,Description,TradeDate,SettledDate,Interest,Amount,Commission,Fee,CUSIP,RecordType
SPY,1,600.00,BUY,SPDR S&P 500,2026-12-10,2026-12-11,0,-600.00,0,0,78462F103,Trade`

    const baseCtx: BrokerSyncSessionContext = {
      profile: 'real',
      ledgerGeneration: 5,
      ledgerMutationRevision: 10
    }

    // 1. Stale ledgerMutationRevision
    const p1 = await service.fetchPreview(
      repos,
      engine,
      { provider: 'firstrade', targetAccountId: accountId, rawContent: sampleCsv },
      baseCtx
    )
    expect(() =>
      service.commitPreview(
        repos,
        engine,
        { previewToken: p1.previewToken, selectedTxIndices: [0] },
        { ...baseCtx, ledgerMutationRevision: 11 }
      )
    ).toThrowError(BrokerSyncError)
    try {
      service.commitPreview(
        repos,
        engine,
        { previewToken: p1.previewToken, selectedTxIndices: [0] },
        baseCtx
      )
    } catch (err) {
      expect((err as BrokerSyncError).code).toBe('INVALID_PREVIEW_TOKEN')
    }

    // 2. Profile change
    const p2 = await service.fetchPreview(
      repos,
      engine,
      { provider: 'firstrade', targetAccountId: accountId, rawContent: sampleCsv },
      baseCtx
    )
    try {
      service.commitPreview(
        repos,
        engine,
        { previewToken: p2.previewToken, selectedTxIndices: [0] },
        { ...baseCtx, profile: 'demo' }
      )
      expect.fail('Expected INVALID_PREVIEW_TOKEN on profile mismatch')
    } catch (err) {
      expect((err as BrokerSyncError).code).toBe('INVALID_PREVIEW_TOKEN')
    }

    // 3. Ledger generation change
    const p3 = await service.fetchPreview(
      repos,
      engine,
      { provider: 'firstrade', targetAccountId: accountId, rawContent: sampleCsv },
      baseCtx
    )
    try {
      service.commitPreview(
        repos,
        engine,
        { previewToken: p3.previewToken, selectedTxIndices: [0] },
        { ...baseCtx, ledgerGeneration: 6 }
      )
      expect.fail('Expected INVALID_PREVIEW_TOKEN on ledgerGeneration mismatch')
    } catch (err) {
      expect((err as BrokerSyncError).code).toBe('INVALID_PREVIEW_TOKEN')
    }

    // 4. TTL expiration (> 30 min)
    const p4 = await service.fetchPreview(
      repos,
      engine,
      { provider: 'firstrade', targetAccountId: accountId, rawContent: sampleCsv },
      baseCtx
    )
    nowMs += BROKER_PREVIEW_TTL_MS + 1_000
    try {
      service.commitPreview(
        repos,
        engine,
        { previewToken: p4.previewToken, selectedTxIndices: [0] },
        baseCtx
      )
      expect.fail('Expected INVALID_PREVIEW_TOKEN after TTL expiry')
    } catch (err) {
      expect((err as BrokerSyncError).code).toBe('INVALID_PREVIEW_TOKEN')
    }

    // 5. invalidatePreviews() clears active tokens
    const p5 = await service.fetchPreview(
      repos,
      engine,
      { provider: 'firstrade', targetAccountId: accountId, rawContent: sampleCsv },
      baseCtx
    )
    expect(service.getActivePreviewCount()).toBe(1)
    service.invalidatePreviews()
    expect(service.getActivePreviewCount()).toBe(0)
    try {
      service.commitPreview(
        repos,
        engine,
        { previewToken: p5.previewToken, selectedTxIndices: [0] },
        baseCtx
      )
      expect.fail('Expected INVALID_PREVIEW_TOKEN after invalidatePreviews()')
    } catch (err) {
      expect((err as BrokerSyncError).code).toBe('INVALID_PREVIEW_TOKEN')
    }

    // 6. Max 16 active preview cap (evicts oldest)
    const tokens: string[] = []
    for (let i = 0; i < MAX_ACTIVE_BROKER_PREVIEWS + 2; i++) {
      const p = await service.fetchPreview(
        repos,
        engine,
        { provider: 'firstrade', targetAccountId: accountId, rawContent: sampleCsv },
        baseCtx
      )
      tokens.push(p.previewToken)
    }
    expect(service.getActivePreviewCount()).toBe(MAX_ACTIVE_BROKER_PREVIEWS)
    try {
      service.commitPreview(
        repos,
        engine,
        { previewToken: tokens[0], selectedTxIndices: [0] },
        baseCtx
      )
      expect.fail('Expected oldest evicted token to fail')
    } catch (err) {
      expect((err as BrokerSyncError).code).toBe('INVALID_PREVIEW_TOKEN')
    }

    // 7. One-time consumption: committing newest succeeds once, 2nd replay rejected
    const latestToken = tokens[tokens.length - 1]
    const okCommit = service.commitPreview(
      repos,
      engine,
      { previewToken: latestToken, selectedTxIndices: [0] },
      baseCtx
    )
    expect(okCommit.importedTxCount).toBe(1)
    try {
      service.commitPreview(
        repos,
        engine,
        { previewToken: latestToken, selectedTxIndices: [0] },
        baseCtx
      )
      expect.fail('Expected INVALID_PREVIEW_TOKEN on replay')
    } catch (err) {
      expect((err as BrokerSyncError).code).toBe('INVALID_PREVIEW_TOKEN')
    }
  })

  it('rolls back the entire SQLite transaction atomically when a later transaction fails during commitPreview', async () => {
    const { securityDir, engine, repos, accountId } = createRealTestDb({ baseCurrency: 'USD' })
    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true)
    })

    // Tx #0 is a valid BUY 5 NVDA; Tx #1 is an oversell SELL 20 NVDA on a later date -> MUST roll back BOTH + auto-created NVDA asset!
    const badBatchCsv = `Symbol,Quantity,Price,Action,Description,TradeDate,SettledDate,Interest,Amount,Commission,Fee,CUSIP,RecordType
NVDA,5,130.00,BUY,NVIDIA CORP,2026-12-08,2026-12-09,0,-650.00,0,0,67066G104,Trade
NVDA,20,135.00,SELL,NVIDIA CORP,2026-12-09,2026-12-10,0,2700.00,0,0,67066G104,Trade`

    const ctx: BrokerSyncSessionContext = {
      profile: 'real',
      ledgerGeneration: 1,
      ledgerMutationRevision: 1
    }

    const preview = await service.fetchPreview(
      repos,
      engine,
      { provider: 'firstrade', targetAccountId: accountId, rawContent: badBatchCsv },
      ctx
    )
    expect(preview.totalTransactionsParsed).toBe(2)

    expect(() =>
      service.commitPreview(
        repos,
        engine,
        { previewToken: preview.previewToken, selectedTxIndices: [0, 1], applyCashCalibration: true },
        ctx
      )
    ).toThrow()

    // Verify 100% atomic rollback: 0 events, 0 position entries, 0 cash entries, 0 auto-created assets, null lastSyncedAt
    const eventCount = engine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM ledger_events')!.cnt
    const posEntryCount = engine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM position_entries')!.cnt
    const cashEntryCount = engine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM cash_entries')!.cnt
    const assetCount = engine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM assets')!.cnt

    expect(eventCount).toBe(0)
    expect(posEntryCount).toBe(0)
    expect(cashEntryCount).toBe(0)
    expect(assetCount).toBe(0)
    expect(service.getStatus().providers.find((p) => p.provider === 'firstrade')?.lastSyncedAt).toBeNull()
  })

  it('commits multi-currency IBKR USD and HKD trades cleanly into a CNY base-currency ledger using historical FX rates', async () => {
    const fixedNow = new Date('2026-12-14T10:00:00.000Z')
    const { securityDir, engine, repos, accountId } = createRealTestDb({
      baseCurrency: 'CNY',
      nowIso: fixedNow.toISOString()
    })

    // Seed historical FX rates for USD/CNY and HKD/CNY
    engine.run(
      `INSERT INTO fx_history (pair, rate_date, rate_micros, source, observed_at, first_available_at, is_manual)
       VALUES ('USD/CNY', '2026-12-01', ?, 'test', '2026-12-01T16:00:00Z', '2026-12-01T16:00:00Z', 0),
              ('HKD/CNY', '2026-12-01', ?, 'test', '2026-12-01T16:00:00Z', '2026-12-01T16:00:00Z', 0)`,
      toFxMicros('7.200000'),
      toFxMicros('0.925000')
    )

    const multiCcyXml = `<FlexQueryResponse>
      <FlexStatements count="1">
        <FlexStatement>
          <Trades>
            <Trade tradeID="MC-1" symbol="AAPL" description="APPLE INC" assetCategory="STK" currency="USD" listingExchange="NASDAQ" tradeDate="20261210" buySell="BUY" quantity="2" tradePrice="200.00" proceeds="-400.00" ibCommission="-1.00" />
            <Trade tradeID="MC-2" symbol="700" description="TENCENT HOLDINGS" assetCategory="STK" currency="HKD" listingExchange="SEHK" tradeDate="20261210" buySell="BUY" quantity="100" tradePrice="400.00" proceeds="-40000.00" ibCommission="-18.00" />
          </Trades>
        </FlexStatement>
      </FlexStatements>
    </FlexQueryResponse>`

    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true),
      nowProvider: () => fixedNow
    })
    const ctx: BrokerSyncSessionContext = {
      profile: 'real',
      ledgerGeneration: 1,
      ledgerMutationRevision: 1
    }

    const preview = await service.fetchPreview(
      repos,
      engine,
      {
        provider: 'ibkr',
        targetAccountId: accountId,
        rawContent: multiCcyXml,
        fileName: 'multi-ccy.xml'
      },
      ctx
    )
    expect(preview.totalTransactionsParsed).toBe(2)

    const committed = service.commitPreview(
      repos,
      engine,
      { previewToken: preview.previewToken, selectedTxIndices: [0, 1] },
      ctx
    )
    expect(committed.importedTxCount).toBe(2)

    const positions = repos.portfolio.listPositions().filter((p) => p.accountId === accountId)
    expect(positions).toHaveLength(2)
    const hkPos = positions.find((p) => p.asset.market === 'HK')!
    const usPos = positions.find((p) => p.asset.market === 'US')!
    expect(hkPos.asset.symbol).toBe('00700')
    expect(hkPos.quantityScaled).toBe(toScaledQty(100))
    expect(usPos.asset.symbol).toBe('AAPL')
    expect(usPos.quantityScaled).toBe(toScaledQty(2))
  })

  it('commits Firstrade OFX DRIP (<REINVEST>) cleanly with live FX fallback and deduplicates on re-import without UNIQUE index collision', async () => {
    const fixedNow = new Date('2026-12-14T10:00:00.000Z')
    const { securityDir, engine, repos, accountId } = createRealTestDb({
      baseCurrency: 'CNY',
      nowIso: fixedNow.toISOString()
    })

    // Seed live FX rate via setManualFxOverride (exercises repos.portfolio.getFxRates() fallback)
    repos.portfolio.setManualFxOverride('USD/CNY', toFxMicros('7.250000'))

    const dripOfx = `OFXHEADER:100
<OFX>
<INVSTMTMSGSRSV1>
<INVSTMTTRNRS>
<INVSTMTRS>
<CURDEF>USD
<INVTRANLIST>
<REINVEST>
<INVTRAN>
<FITID>FT-DRIP-501
<DTTRADE>20261205120000[-5:EST]
<MEMO>VTI Dividend Reinvestment
</INVTRAN>
<SECID><UNIQUEID>922908769<UNIQUEIDTYPE>CUSIP</SECID>
<UNITS>0.5
<UNITPRICE>280.00
<TOTAL>140.00
</REINVEST>
</INVTRANLIST>
</INVSTMTRS>
</INVSTMTTRNRS>
</INVSTMTMSGSRSV1>
<SECLISTMSGSRSV1>
<SECLIST>
<STOCKINFO>
<SECINFO>
<SECID><UNIQUEID>922908769<UNIQUEIDTYPE>CUSIP</SECID>
<SECNAME>VANGUARD TOTAL STOCK MARKET ETF
<TICKER>VTI
</SECINFO>
</STOCKINFO>
</SECLIST>
</SECLISTMSGSRSV1>
</OFX>`

    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true),
      nowProvider: () => fixedNow
    })

    const ctx1: BrokerSyncSessionContext = {
      profile: 'real',
      ledgerGeneration: 1,
      ledgerMutationRevision: 1
    }
    const preview1 = await service.fetchPreview(
      repos,
      engine,
      {
        provider: 'firstrade',
        targetAccountId: accountId,
        rawContent: dripOfx,
        fileName: 'drip.ofx'
      },
      ctx1
    )
    expect(preview1.totalTransactionsParsed).toBe(1)
    expect(preview1.transactions[0].tx.eventType).toBe('DRIP')

    const committed = service.commitPreview(
      repos,
      engine,
      { previewToken: preview1.previewToken, selectedTxIndices: [0] },
      ctx1
    )
    expect(committed.importedTxCount).toBe(1)

    const positions = repos.portfolio.listPositions().filter((p) => p.accountId === accountId)
    expect(positions).toHaveLength(1)
    expect(positions[0].asset.symbol).toBe('VTI')
    expect(positions[0].quantityScaled).toBe(toScaledQty('0.5'))

    // Re-importing same DRIP OFX flags as duplicate
    const preview2 = await service.fetchPreview(
      repos,
      engine,
      {
        provider: 'firstrade',
        targetAccountId: accountId,
        rawContent: dripOfx,
        fileName: 'drip.ofx'
      },
      { profile: 'real', ledgerGeneration: 2, ledgerMutationRevision: 2 }
    )
    expect(preview2.newTransactionsCount).toBe(0)
    expect(preview2.duplicateTransactionsCount).toBe(1)
  })
})
