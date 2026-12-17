import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import { createRepositories, type DomainRepositories } from '../src/main/db/repositories'
import {
  BrokerSyncService,
  generateEphemeralLoopbackTlsCredentials,
  type BrokerSyncSessionContext,
  type SchwabOAuthCallbackCapture
} from '../src/main/services/broker/brokerSyncService'
import {
  ALLOWED_CATALYST_HOSTS,
  MARKET_NEWSFLASH_TTL_MS,
  createSymbolCatalystService,
  summarizeCatalystSentiment,
  validateAllowedCatalystUrl
} from '../src/main/services/intel/symbolCatalystService'
import type { SafeStorageLike } from '../src/main/services/ocr/ocrService'
import {
  classifyOptionPositions,
  parseBrokerExportContent,
  parseFirstradeExport,
  parseIbkrFlexXml,
  parseOccOptionSymbol,
  parseSchwabExport
} from '../src/shared/engine/brokerSyncParsers'
import { QTY_SCALE, toScaledQty } from '../src/shared/engine/money'
import type { CurrencyCode, ProfileId } from '../src/shared/types/domain'

const tempDirs: string[] = []
const servicesToDispose: BrokerSyncService[] = []
const enginesToClose: SqliteEngine[] = []
const serversToClose: net.Server[] = []

function makeTempDir(prefix = 'hf-v170-broker-'): string {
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

  initializeFreshDatabase(engine, { profile, baseCurrency, nowIso })
  const repos = createRepositories(engine, {
    nowProvider: () => new Date(nowIso)
  })
  const groups = repos.portfolio.listGroups()
  const defaultGroup = groups.find((g) => g.scope === 'investment') ?? groups[0]
  const acct = repos.portfolio.upsertAccount({
    name: 'US Options & Equity Broker',
    institution: 'Charles Schwab',
    accountType: 'broker',
    defaultCurrency: baseCurrency,
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: defaultGroup.id
  })

  return { tmpDir, securityDir, engine, repos, accountId: acct.id }
}

function rawHttpsRequest(
  urlString: string,
  options: { method?: string; headers?: Record<string, string> } = {}
): Promise<{
  statusCode: number
  headers: Record<string, string | string[] | undefined>
  body: string
  peerCertSubject: string | undefined
  peerCertSan: string | undefined
}> {
  const parsed = new URL(urlString)
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method ?? 'GET',
        headers: options.headers,
        rejectUnauthorized: false
      },
      (res) => {
        const tlsSocket = res.socket as { getPeerCertificate?: () => { subject?: { CN?: string }; subjectaltname?: string } }
        const peerCert = typeof tlsSocket.getPeerCertificate === 'function' ? tlsSocket.getPeerCertificate() : undefined
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf-8'),
            peerCertSubject: peerCert?.subject?.CN,
            peerCertSan: peerCert?.subjectaltname
          })
        })
      }
    )
    req.on('error', reject)
    req.end()
  })
}

function makeWebResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' }
): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return new Response(text, { status, headers: new Headers(headers) })
}

afterEach(async () => {
  while (servicesToDispose.length > 0) {
    try {
      servicesToDispose.pop()!.dispose()
    } catch {
      // ignore
    }
  }
  while (serversToClose.length > 0) {
    const srv = serversToClose.pop()!
    await new Promise<void>((resolve) => {
      try {
        srv.close(() => resolve())
      } catch {
        resolve()
      }
    })
  }
  while (enginesToClose.length > 0) {
    try {
      enginesToClose.pop()!.close()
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

// ---------------------------------------------------------------------------
// A) Schwab Automatic Ephemeral Self-Signed Loopback HTTPS (127.0.0.1)
// ---------------------------------------------------------------------------

describe('v1.7.0 A) Schwab Ephemeral Self-Signed Loopback HTTPS (127.0.0.1)', () => {
  it('generates a valid in-memory RSA 2048 X.509 v3 certificate with CN=127.0.0.1, SAN IP:127.0.0.1 + DNS:localhost, and 24-hour validity', () => {
    const fixedNow = new Date('2026-12-14T12:00:00.456Z')
    const creds = generateEphemeralLoopbackTlsCredentials({ now: fixedNow })

    expect(creds.key).toContain('-----BEGIN PRIVATE KEY-----')
    expect(creds.cert).toContain('-----BEGIN CERTIFICATE-----')
    expect(creds.subjectAltNames).toEqual(['IP:127.0.0.1', 'DNS:localhost'])

    // Verify RSA 2048 private key
    const privKey = crypto.createPrivateKey(creds.key)
    expect(privKey.asymmetricKeyType).toBe('rsa')
    expect(privKey.asymmetricKeyDetails?.modulusLength).toBe(2048)

    // Verify X.509 v3 structure, self-signature, SANs, and exact 24-hour validity window
    const x509 = new crypto.X509Certificate(creds.cert)
    expect(x509.subject).toContain('CN=127.0.0.1')
    expect(x509.issuer).toContain('CN=127.0.0.1')
    expect(x509.checkIP('127.0.0.1')).toBe('127.0.0.1')
    expect(x509.checkHost('localhost')).toBe('localhost')
    expect(x509.checkHost('evil.example.com')).toBeUndefined()
    expect(x509.subjectAltName).toContain('IP Address:127.0.0.1')
    expect(x509.subjectAltName).toContain('DNS:localhost')
    expect(x509.verify(x509.publicKey)).toBe(true)
    expect(x509.checkPrivateKey(privKey)).toBe(true)
    expect(x509.fingerprint256).toBe(creds.fingerprint256)

    const validFromMs = Date.parse(x509.validFrom)
    const validToMs = Date.parse(x509.validTo)
    expect(validToMs - validFromMs).toBe(24 * 60 * 60 * 1000)
    expect(Date.parse(creds.validFrom)).toBe(Date.parse('2026-12-14T12:00:00.000Z'))
    expect(Date.parse(creds.validTo)).toBe(Date.parse('2026-12-15T12:00:00.000Z'))
  })

  it('auto-starts live https_loopback_self_signed server without tlsOptions, validates CSRF state over real HTTPS, serves bilingual 200 HTML, and auto-closes cleanly', async () => {
    const tmpDir = makeTempDir('hf-v170-schwab-tls-')
    const securityDir = path.join(tmpDir, 'security')
    const fixedNow = new Date('2026-12-14T15:00:00.000Z')
    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true),
      nowProvider: () => fixedNow
    })
    servicesToDispose.push(service)

    const expectedState = 'v170-schwab-https-csrf-token-99'
    const authCode = 'SCHWAB_LIVE_HTTPS_CODE_8842'
    const capturedEvents: SchwabOAuthCallbackCapture[] = []

    // Start on https://127.0.0.1:0/callback WITHOUT custom tlsOptions -> auto-generates ephemeral cert!
    const handle = await service.startSchwabOAuthCallbackListener({
      redirectUri: 'https://127.0.0.1:0/callback',
      expectedState,
      timeoutMs: 10_000,
      onSchwabCallbackCaptured: (ev) => capturedEvents.push(ev)
    })

    expect(handle.listening).toBe(true)
    expect(handle.listenerMode).toBe('https_loopback_self_signed')
    expect(handle.bindHost).toBe('127.0.0.1')
    expect(handle.port).toBeGreaterThan(0)
    expect(handle.callbackUrl).toBe(`https://127.0.0.1:${handle.port}/callback`)
    expect(handle.manualPasteFallbackAvailable).toBe(true)

    // Strictly in-memory: ZERO cert or key files written to disk!
    const securityDirFiles = fs.readdirSync(securityDir)
    expect(securityDirFiles.some((f) => /\.(pem|key|crt|cer|pfx)$/i.test(f))).toBe(false)

    // 1. Mismatched CSRF state over live HTTPS -> 400 HTML, listener remains open
    const badStateRes = await rawHttpsRequest(
      `${handle.callbackUrl}?code=FORGED&state=wrong-csrf-token`
    )
    expect(badStateRes.statusCode).toBe(400)
    expect(badStateRes.peerCertSubject).toBe('127.0.0.1')
    expect(badStateRes.peerCertSan).toContain('IP Address:127.0.0.1')
    expect(badStateRes.peerCertSan).toContain('DNS:localhost')
    expect(badStateRes.body).toContain('CSRF')
    expect(badStateRes.body).not.toContain('FORGED')
    expect(service.getSchwabOAuthCallbackListenerStatus().listening).toBe(true)

    // 2. DNS rebinding Host header over live HTTPS -> 403, listener remains open
    const badHostRes = await rawHttpsRequest(
      `${handle.callbackUrl}?code=${authCode}&state=${expectedState}`,
      { headers: { Host: `attacker.test:${handle.port}` } }
    )
    expect(badHostRes.statusCode).toBe(403)
    expect(service.getSchwabOAuthCallbackListenerStatus().listening).toBe(true)

    // 3. Legitimate live HTTPS callback -> 200 bilingual HTML, captures code, auto-closes cleanly
    const [okRes, captured] = await Promise.all([
      rawHttpsRequest(
        `${handle.callbackUrl}?code=${encodeURIComponent(authCode)}&state=${encodeURIComponent(expectedState)}`
      ),
      handle.waitForCode
    ])

    expect(okRes.statusCode).toBe(200)
    expect(okRes.headers['content-type']).toContain('text/html')
    expect(okRes.headers['x-frame-options']).toBe('DENY')
    expect(okRes.body).toContain('Charles Schwab Authorization Captured')
    expect(okRes.body).toContain('授权码已接收')
    expect(okRes.body).not.toContain(authCode)
    expect(okRes.body).not.toContain(expectedState)

    expect(captured).toEqual({
      code: authCode,
      state: expectedState,
      callbackUrl: handle.callbackUrl,
      capturedAt: fixedNow.toISOString(),
      captureSource: 'loopback_listener'
    })
    expect(capturedEvents).toHaveLength(1)

    // 4. Listener immediately auto-closed after single capture
    expect(service.getSchwabOAuthCallbackListenerStatus().active).toBe(false)
    expect(service.getSchwabOAuthCallbackListenerStatus().listening).toBe(false)
    await expect(
      rawHttpsRequest(`${handle.callbackUrl}?code=REPLAY&state=${expectedState}`)
    ).rejects.toThrow()

    // 5. Also verify https://localhost:0/callback auto-generates ephemeral TLS and accepts Host: localhost:<port>
    const localhostHandle = await service.startSchwabOAuthCallbackListener({
      redirectUri: 'https://localhost:0/callback',
      expectedState: 'localhost-csrf-state-77',
      timeoutMs: 10_000
    })
    expect(localhostHandle.listening).toBe(true)
    expect(localhostHandle.listenerMode).toBe('https_loopback_self_signed')
    expect(localhostHandle.bindHost).toBe('127.0.0.1')
    const [lhRes, lhCaptured] = await Promise.all([
      rawHttpsRequest(
        `https://127.0.0.1:${localhostHandle.port}/callback?code=LOCALHOST_CODE_42&state=localhost-csrf-state-77`,
        { headers: { Host: `localhost:${localhostHandle.port}` } }
      ),
      localhostHandle.waitForCode
    ])
    expect(lhRes.statusCode).toBe(200)
    expect(lhCaptured.code).toBe('LOCALHOST_CODE_42')
    expect(service.getSchwabOAuthCallbackListenerStatus().listening).toBe(false)
  })

  it('gracefully falls back to manual_https_paste_fallback when ephemeral TLS generation or port bind fails', async () => {
    const tmpDir = makeTempDir('hf-v170-schwab-fallback-')
    const service = new BrokerSyncService({
      securityDir: path.join(tmpDir, 'security'),
      safeStorage: createMockSafeStorage(true)
    })
    servicesToDispose.push(service)

    // 1. Cert generation error -> clean fallback to manual_https_paste_fallback
    const genFailHandle = await service.startSchwabOAuthCallbackListener({
      redirectUri: 'https://127.0.0.1:0/callback',
      expectedState: 'fallback-state-gen',
      timeoutMs: 5_000,
      tlsGenerator: () => {
        throw new Error('simulated crypto keygen failure')
      }
    })
    expect(genFailHandle.listening).toBe(false)
    expect(genFailHandle.listenerMode).toBe('manual_https_paste_fallback')
    expect(genFailHandle.manualPasteFallbackAvailable).toBe(true)
    expect(genFailHandle.notice).toContain('manual HTTPS callback URL paste')
    const manualFromGenFail = service.submitSchwabManualCallbackUrl(
      'https://127.0.0.1:8182/callback?code=MANUAL_AFTER_GEN_FAIL&state=fallback-state-gen'
    )
    expect(await genFailHandle.waitForCode).toEqual(manualFromGenFail)

    // 2. Port bind failure (EADDRINUSE on occupied 127.0.0.1 port) -> clean fallback to manual_https_paste_fallback
    const blocker = net.createServer()
    serversToClose.push(blocker)
    const occupiedPort = await new Promise<number>((resolve, reject) => {
      blocker.once('error', reject)
      blocker.listen(0, '127.0.0.1', () => {
        const addr = blocker.address()
        if (!addr || typeof addr !== 'object') {
          reject(new Error('Failed to get blocker port'))
          return
        }
        resolve(addr.port)
      })
    })

    const bindFailHandle = await service.startSchwabOAuthCallbackListener({
      redirectUri: `https://127.0.0.1:${occupiedPort}/callback`,
      expectedState: 'fallback-state-bind',
      timeoutMs: 5_000
    })
    expect(bindFailHandle.listening).toBe(false)
    expect(bindFailHandle.listenerMode).toBe('manual_https_paste_fallback')
    expect(bindFailHandle.port).toBe(occupiedPort)
    const manualFromBindFail = service.submitSchwabManualCallbackUrl(
      `https://127.0.0.1:${occupiedPort}/callback?code=MANUAL_AFTER_BIND_FAIL&state=fallback-state-bind`
    )
    expect(await bindFailHandle.waitForCode).toEqual(manualFromBindFail)
  })
})

// ---------------------------------------------------------------------------
// B) Basic US Equity Options Read-Only Support (`optionPositions[]`)
// ---------------------------------------------------------------------------

describe('v1.7.0 B) Read-Only US Equity Options Parser & Covered Call / CSP Detection', () => {
  it('parses standard 21-char OCC, compact OCC, and readable broker option symbols while rejecting plain tickers and invalid dates', () => {
    expect(parseOccOptionSymbol('AAPL  270115C00250000')).toEqual({
      brokerSymbol: 'AAPL  270115C00250000',
      underlyingSymbol: 'AAPL',
      expirationDate: '2027-01-15',
      putCall: 'CALL',
      strikeMinor: 25_000
    })

    expect(parseOccOptionSymbol('AAPL270115C250')).toEqual({
      brokerSymbol: 'AAPL270115C250',
      underlyingSymbol: 'AAPL',
      expirationDate: '2027-01-15',
      putCall: 'CALL',
      strikeMinor: 25_000
    })

    expect(parseOccOptionSymbol('NVDA 01/15/2027 150.00 C')).toEqual({
      brokerSymbol: 'NVDA 01/15/2027 150.00 C',
      underlyingSymbol: 'NVDA',
      expirationDate: '2027-01-15',
      putCall: 'CALL',
      strikeMinor: 15_000
    })

    expect(parseOccOptionSymbol('SPY   261218P00550500')).toEqual({
      brokerSymbol: 'SPY   261218P00550500',
      underlyingSymbol: 'SPY',
      expirationDate: '2026-12-18',
      putCall: 'PUT',
      strikeMinor: 55_050
    })

    expect(parseOccOptionSymbol('BRK B 270115P00450000')).toEqual({
      brokerSymbol: 'BRK B 270115P00450000',
      underlyingSymbol: 'BRK.B',
      expirationDate: '2027-01-15',
      putCall: 'PUT',
      strikeMinor: 45_000
    })

    expect(parseOccOptionSymbol('MSFT 15JAN27 450.5 P')).toEqual({
      brokerSymbol: 'MSFT 15JAN27 450.5 P',
      underlyingSymbol: 'MSFT',
      expirationDate: '2027-01-15',
      putCall: 'PUT',
      strikeMinor: 45_050
    })

    expect(parseOccOptionSymbol('AAPL Jan 15, 2027 $250.00 Put')).toEqual({
      brokerSymbol: 'AAPL Jan 15, 2027 $250.00 Put',
      underlyingSymbol: 'AAPL',
      expirationDate: '2027-01-15',
      putCall: 'PUT',
      strikeMinor: 25_000
    })

    // Non-options & invalid dates MUST return null
    expect(parseOccOptionSymbol('AAPL')).toBeNull()
    expect(parseOccOptionSymbol('BRK.B')).toBeNull()
    expect(parseOccOptionSymbol('00700.HK')).toBeNull()
    expect(parseOccOptionSymbol('AAPL270230C250')).toBeNull() // Feb 30 invalid
    expect(parseOccOptionSymbol('AAPL  270115C00000000')).toBeNull() // 0 strike invalid
    expect(parseOccOptionSymbol('A'.repeat(200))).toBeNull()
  })

  it('extracts read-only optionPositions across IBKR Flex XML & CSV with covered_call / short_call / cash_secured_put detection while keeping spot positions & trades unpolluted', () => {
    const ibkrXml = `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse queryName="OptionsCheck" type="AF">
  <FlexStatements count="1">
    <FlexStatement accountId="U9999999">
      <OpenPositions>
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="STK" symbol="AAPL" description="APPLE INC" listingExchange="NASDAQ" currency="USD" position="150" costBasisPrice="190.00" markPrice="230.00" positionValue="34500.00" />
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="OPT" symbol="AAPL  270115C00250000" underlyingSymbol="AAPL" putCall="C" strike="250" expiry="20270115" multiplier="100" listingExchange="SMART" currency="USD" position="-1" costBasisPrice="5.20" markPrice="3.10" positionValue="-310.00" />
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="OPT" symbol="AAPL  270219C00260000" underlyingSymbol="AAPL" putCall="C" strike="260" expiry="20270219" multiplier="100" listingExchange="SMART" currency="USD" position="-1" costBasisPrice="4.00" markPrice="4.50" positionValue="-450.00" />
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="OPT" symbol="NVDA  270115P00150000" underlyingSymbol="NVDA" putCall="P" strike="150" expiry="20270115" multiplier="100" listingExchange="SMART" currency="USD" position="-2" costBasisPrice="6.00" markPrice="4.25" positionValue="-850.00" />
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="OPT" symbol="MSFT  270115C00450000" underlyingSymbol="MSFT" putCall="C" strike="450" expiry="20270115" multiplier="100" listingExchange="SMART" currency="USD" position="1" costBasisPrice="10.00" markPrice="12.50" positionValue="1250.00" />
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="FUT" symbol="ESH7" listingExchange="CME" currency="USD" position="1" markPrice="6000.00" positionValue="300000.00" />
      </OpenPositions>
      <Trades>
        <Trade levelOfDetail="EXECUTION" assetCategory="OPT" symbol="AAPL  270115C00250000" currency="USD" tradeDate="20261210" buySell="SELL" quantity="-1" tradePrice="5.20" proceeds="520.00" ibCommission="-1.05" />
      </Trades>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`

    const snap = parseIbkrFlexXml(ibkrXml, 'ibkr-options.xml')
    // Spot positions contain ONLY the 150 AAPL shares (zero options, zero futures!)
    expect(snap.positions).toHaveLength(1)
    expect(snap.positions[0].symbol).toBe('AAPL')
    expect(snap.positions[0].quantityScaled).toBe(150 * QTY_SCALE)
    // Option trade MUST NOT enter spot ledger transactions
    expect(snap.transactions).toHaveLength(0)
    // Futures safely skipped with warning
    expect(snap.warnings.some((w) => w.includes('FUT'))).toBe(true)

    expect(snap.optionPositions).toHaveLength(4)
    const [cc, nakedCall, csp, longCall] = snap.optionPositions!

    // 150 AAPL shares cover the first 1-contract short call (100 shares consumed), leaving 50 shares
    expect(cc).toMatchObject({
      brokerSymbol: 'AAPL  270115C00250000',
      underlyingSymbol: 'AAPL',
      putCall: 'CALL',
      strikeMinor: 25_000,
      expirationDate: '2027-01-15',
      contracts: 1,
      side: 'SHORT',
      strategyHint: 'covered_call',
      marketValueMinor: -31_000,
      costBasisMinor: 52_000,
      unrealizedPnlMinor: 21_000, // $520 received - $310 buyback = +$210 profit
      currency: 'USD'
    })

    // Only 50 AAPL shares remain (< 100 needed) -> second short call is classified as short_call!
    expect(nakedCall).toMatchObject({
      underlyingSymbol: 'AAPL',
      side: 'SHORT',
      strategyHint: 'short_call',
      unrealizedPnlMinor: -5_000 // $400 received - $450 buyback = -$50 loss
    })

    // Short put -> cash_secured_put
    expect(csp).toMatchObject({
      underlyingSymbol: 'NVDA',
      putCall: 'PUT',
      strikeMinor: 15_000,
      contracts: 2,
      side: 'SHORT',
      strategyHint: 'cash_secured_put',
      marketValueMinor: -85_000,
      costBasisMinor: 120_000,
      unrealizedPnlMinor: 35_000
    })

    // Long call -> long_call
    expect(longCall).toMatchObject({
      underlyingSymbol: 'MSFT',
      putCall: 'CALL',
      contracts: 1,
      side: 'LONG',
      strategyHint: 'long_call',
      marketValueMinor: 125_000,
      costBasisMinor: 100_000,
      unrealizedPnlMinor: 25_000
    })

    // IBKR Activity CSV with options + spot shares
    const ibkrCsv = [
      'Statement,Header,Field Name,Field Value',
      'Statement,Data,BrokerName,Interactive Brokers',
      'Open Positions,Header,DataDiscriminator,Asset Category,Currency,Symbol,Quantity,Mult,Cost Price,Close Price,Value',
      'Open Positions,Data,Summary,Stocks,USD,AAPL,100,1,200.00,230.00,23000.00',
      'Open Positions,Data,Summary,Equity and Index Options,USD,AAPL 15JAN27 250 C,-1,100,4.50,2.50,-250.00'
    ].join('\n')
    const csvSnap = parseBrokerExportContent('ibkr', ibkrCsv, 'ibkr-activity-opt.csv')
    expect(csvSnap.positions).toHaveLength(1)
    expect(csvSnap.optionPositions).toHaveLength(1)
    expect(csvSnap.optionPositions![0]).toMatchObject({
      underlyingSymbol: 'AAPL',
      expirationDate: '2027-01-15',
      strikeMinor: 25_000,
      putCall: 'CALL',
      side: 'SHORT',
      strategyHint: 'covered_call',
      unrealizedPnlMinor: 20_000
    })
  })

  it('extracts read-only optionPositions from Schwab API JSON & Positions CSV and skips option trades in Transactions CSV', () => {
    const schwabJson = JSON.stringify({
      accounts: [
        {
          securitiesAccount: {
            currentBalances: { cashBalance: 25000.0 },
            positions: [
              {
                longQuantity: 100,
                shortQuantity: 0,
                averagePrice: 210.0,
                marketValue: 23000.0,
                instrument: { assetType: 'EQUITY', symbol: 'AAPL', description: 'APPLE INC' }
              },
              {
                longQuantity: 0,
                shortQuantity: 1,
                averagePrice: 4.8,
                marketValue: -320.0,
                instrument: {
                  assetType: 'OPTION',
                  symbol: 'AAPL  270115C00250000',
                  underlyingSymbol: 'AAPL',
                  putCall: 'CALL',
                  multiplier: 100
                }
              },
              {
                longQuantity: 0,
                shortQuantity: 1,
                averagePrice: 5.5,
                marketValue: -400.0,
                instrument: {
                  assetType: 'OPTION',
                  symbol: 'NVDA  270115P00140000',
                  underlyingSymbol: 'NVDA',
                  putCall: 'PUT',
                  multiplier: 100
                }
              }
            ]
          }
        }
      ],
      transactions: [
        {
          activityId: 55501,
          tradeDate: '2026-12-10T15:00:00+0000',
          type: 'TRADE',
          description: 'SELL TO OPEN AAPL CALL',
          netAmount: 479.35,
          transferItems: [
            {
              instrument: { assetType: 'OPTION', symbol: 'AAPL  270115C00250000' },
              amount: -1,
              price: 4.8
            }
          ]
        }
      ]
    })

    const apiSnap = parseSchwabExport(schwabJson, 'schwab-opt-api.json')
    expect(apiSnap.positions).toHaveLength(1)
    expect(apiSnap.transactions).toHaveLength(0) // Option trade excluded from spot ledger
    expect(apiSnap.optionPositions).toHaveLength(2)
    expect(apiSnap.optionPositions![0]).toMatchObject({
      underlyingSymbol: 'AAPL',
      strategyHint: 'covered_call',
      unrealizedPnlMinor: 16_000
    })
    expect(apiSnap.optionPositions![1]).toMatchObject({
      underlyingSymbol: 'NVDA',
      strategyHint: 'cash_secured_put',
      unrealizedPnlMinor: 15_000
    })

    const schwabPosCsv = [
      '"Symbol","Description","Qty (Quantity)","Price","Mkt Val (Market Value)","Cost Basis","Security Type"',
      '"NVDA 01/15/2027 150.00 P","PUT NVIDIA CORP","-1","$3.20","-$320.00","$500.00","Option"',
      '"NVDA","NVIDIA CORP","200","$145.00","$29,000.00","$24,000.00","Equity"',
      '"NVDA 01/15/2027 170.00 C","CALL NVIDIA CORP","-2","$2.10","-$420.00","$700.00","Option"'
    ].join('\n')
    const csvSnap = parseSchwabExport(schwabPosCsv, 'schwab-opt-pos.csv')
    expect(csvSnap.positions).toHaveLength(1)
    expect(csvSnap.optionPositions).toHaveLength(2)
    // Order-independent classification: 200 NVDA shares cover the 2-contract short call even though rows were interleaved!
    expect(csvSnap.optionPositions![0]).toMatchObject({
      underlyingSymbol: 'NVDA',
      putCall: 'PUT',
      strategyHint: 'cash_secured_put',
      unrealizedPnlMinor: 18_000
    })
    expect(csvSnap.optionPositions![1]).toMatchObject({
      underlyingSymbol: 'NVDA',
      putCall: 'CALL',
      contracts: 2,
      strategyHint: 'covered_call',
      unrealizedPnlMinor: 28_000
    })

    // Schwab Transactions CSV with option symbol MUST skip option trade
    const schwabTxCsv = [
      '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
      '"12/10/2026","Buy to Open","NVDA 01/15/2027 150.00 C","CALL NVDA","1","$5.00","$0.65","($500.65)"',
      '"12/11/2026","Buy","NVDA","NVIDIA CORP","10","$140.00","$0.00","($1,400.00)"'
    ].join('\n')
    const txSnap = parseSchwabExport(schwabTxCsv, 'schwab-opt-tx.csv')
    expect(txSnap.transactions).toHaveLength(1)
    expect(txSnap.transactions[0].symbol).toBe('NVDA')
    expect(txSnap.warnings.some((w) => w.includes('NVDA 01/15/2027 150.00 C'))).toBe(true)
  })

  it('extracts read-only optionPositions from Firstrade CSV & OFX and never writes options into SQLite ledger during commitPreview', async () => {
    const firstradeCsv = [
      'Symbol,Description,Quantity,Last Price,Cost Basis,Market Value,Security Type',
      'AAPL,APPLE INC,100,$230.00,"$20,000.00","$23,000.00",Equity',
      'AAPL270115C250,AAPL CALL 250,-1,$3.00,"$550.00","-$300.00",OPT',
      'MSFT270115P400,MSFT PUT 400,2,$4.50,"$800.00","$900.00",OPT'
    ].join('\n')

    const ftCsvSnap = parseFirstradeExport(firstradeCsv, 'ft-opt-pos.csv')
    expect(ftCsvSnap.positions).toHaveLength(1)
    expect(ftCsvSnap.optionPositions).toHaveLength(2)
    expect(ftCsvSnap.optionPositions![0]).toMatchObject({
      underlyingSymbol: 'AAPL',
      strategyHint: 'covered_call',
      strikeMinor: 25_000,
      unrealizedPnlMinor: 25_000
    })
    expect(ftCsvSnap.optionPositions![1]).toMatchObject({
      underlyingSymbol: 'MSFT',
      putCall: 'PUT',
      side: 'LONG',
      strategyHint: 'long_put',
      unrealizedPnlMinor: 10_000
    })

    // Firstrade OFX with <POSSTOCK> + <POSOPT> + <OPTINFO> + <BUYOPT>
    const firstradeOfx = `OFXHEADER:100
DATA:OFXSGML
<OFX>
  <INVSTMTMSGSRSV1>
    <INVSTMTTRNRS>
      <INVSTMTRS>
        <CURDEF>USD
        <INVTRANLIST>
          <BUYSTOCK>
            <INVBUY>
              <INVTRAN><FITID>FT-STK-1<DTTRADE>20261201120000[-5:EST]<MEMO>BUY 100 AAPL</INVTRAN>
              <SECID><UNIQUEID>037833100<UNIQUEIDTYPE>CUSIP</SECID>
              <UNITS>100<UNITPRICE>220.00<COMMISSION>0<FEES>0<TOTAL>-22000.00
            </INVBUY>
          </BUYSTOCK>
          <BUYOPT>
            <INVBUY>
              <INVTRAN><FITID>FT-OPT-TX-1<DTTRADE>20261210120000[-5:EST]<MEMO>BUY OPT</INVTRAN>
              <SECID><UNIQUEID>OPT-AAPL-250C<UNIQUEIDTYPE>CUSIP</SECID>
              <UNITS>1<UNITPRICE>4.00<TOTAL>-400.00
            </INVBUY>
          </BUYOPT>
        </INVTRANLIST>
        <INVPOSLIST>
          <POSSTOCK>
            <INVPOS>
              <SECID><UNIQUEID>037833100<UNIQUEIDTYPE>CUSIP</SECID>
              <UNITS>100<UNITPRICE>230.00<MKTVAL>23000.00
            </INVPOS>
          </POSSTOCK>
          <POSOPT>
            <INVPOS>
              <SECID><UNIQUEID>OPT-AAPL-250C<UNIQUEIDTYPE>CUSIP</SECID>
              <POSTYPE>SHORT<UNITS>1<UNITPRICE>2.80<MKTVAL>-280.00<AVGCOST>4.80
            </INVPOS>
          </POSOPT>
        </INVPOSLIST>
      </INVSTMTRS>
    </INVSTMTTRNRS>
  </INVSTMTMSGSRSV1>
  <SECLISTMSGSRSV1>
    <SECLIST>
      <STOCKINFO>
        <SECINFO><SECID><UNIQUEID>037833100<UNIQUEIDTYPE>CUSIP</SECID><SECNAME>APPLE INC<TICKER>AAPL</SECINFO>
      </STOCKINFO>
      <OPTINFO>
        <SECINFO><SECID><UNIQUEID>OPT-AAPL-250C<UNIQUEIDTYPE>CUSIP</SECID><SECNAME>AAPL JAN 15 2027 250 CALL<TICKER>AAPL  270115C00250000</SECINFO>
        <OPTTYPE>CALL<STRIKEPRICE>250.00<DTEXPIRE>20270115<SHPERCTRCT>100
      </OPTINFO>
    </SECLIST>
  </SECLISTMSGSRSV1>
</OFX>`

    // Run end-to-end through BrokerSyncService.fetchPreview + commitPreview with real SQLite!
    const fixedNow = new Date('2026-12-14T10:00:00.000Z')
    const { securityDir, engine, repos, accountId } = createRealTestDb({
      nowIso: fixedNow.toISOString()
    })
    const service = new BrokerSyncService({
      securityDir,
      safeStorage: createMockSafeStorage(true),
      nowProvider: () => fixedNow
    })
    servicesToDispose.push(service)

    const ctx: BrokerSyncSessionContext = {
      profile: 'real',
      ledgerGeneration: 1,
      ledgerMutationRevision: 1
    }

    const preview = await service.fetchPreview(
      repos,
      engine,
      {
        provider: 'firstrade',
        targetAccountId: accountId,
        rawContent: firstradeOfx,
        fileName: 'firstrade-options.ofx'
      },
      ctx
    )

    // Only the 1 spot BUYSTOCK enters reconciliation transactions; BUYOPT is skipped
    expect(preview.totalTransactionsParsed).toBe(1)
    expect(preview.transactions[0].tx.symbol).toBe('AAPL')
    expect(preview.positionDiffs).toHaveLength(1)
    expect(preview.positionDiffs[0].symbol).toBe('AAPL')

    // Read-only optionPositions attached on preview with deterministic DTE from nowProvider (2026-12-14 -> 2027-01-15 = 32 days)
    expect(preview.optionPositions).toHaveLength(1)
    expect(preview.optionPositions![0]).toMatchObject({
      underlyingSymbol: 'AAPL',
      putCall: 'CALL',
      strikeMinor: 25_000,
      expirationDate: '2027-01-15',
      contracts: 1,
      side: 'SHORT',
      strategyHint: 'covered_call',
      marketValueMinor: -28_000,
      costBasisMinor: 48_000,
      unrealizedPnlMinor: 20_000,
      dteDays: 32
    })

    // Commit writes ONLY the spot equity AAPL buy (100 shares) and ZERO option assets into SQLite!
    const commitRes = service.commitPreview(
      repos,
      engine,
      { previewToken: preview.previewToken, selectedTxIndices: [0] },
      ctx
    )
    expect(commitRes.importedTxCount).toBe(1)
    const dbPositions = repos.portfolio.listPositions().filter((p) => p.accountId === accountId)
    expect(dbPositions).toHaveLength(1)
    expect(dbPositions[0].asset.symbol).toBe('AAPL')
    expect(dbPositions[0].quantityScaled).toBe(toScaledQty(100))

    // Also sanity-check pure classifyOptionPositions helper directly
    const reclassified = classifyOptionPositions(preview.optionPositions!, [], '2026-12-14')
    expect(reclassified[0].strategyHint).toBe('short_call') // Without spot shares -> short_call
    expect(reclassified[0].dteDays).toBe(32)
  })
})

// ---------------------------------------------------------------------------
// C) Zero-Key Public Financial Newsflash & Catalyst Sentiment Summary
// ---------------------------------------------------------------------------

describe('v1.7.0 C) Catalyst Sentiment Summary & Fail-Open Zero-Key Market Newsflash', () => {
  it('computes deterministic catalystSentimentSummary across all 5 overallTone states', async () => {
    expect(summarizeCatalystSentiment([])).toEqual({
      positiveCount: 0,
      cautionCount: 0,
      neutralCount: 0,
      overallTone: 'unavailable'
    })
    expect(
      summarizeCatalystSentiment([{ sentimentHint: 'positive' }, { sentimentHint: 'neutral' }])
    ).toEqual({
      positiveCount: 1,
      cautionCount: 0,
      neutralCount: 1,
      overallTone: 'positive'
    })
    expect(
      summarizeCatalystSentiment([{ sentimentHint: 'caution' }, { sentimentHint: 'caution' }])
    ).toEqual({
      positiveCount: 0,
      cautionCount: 2,
      neutralCount: 0,
      overallTone: 'caution'
    })
    expect(
      summarizeCatalystSentiment([{ sentimentHint: 'positive' }, { sentimentHint: 'caution' }])
    ).toEqual({
      positiveCount: 1,
      cautionCount: 1,
      neutralCount: 0,
      overallTone: 'mixed'
    })
    expect(
      summarizeCatalystSentiment([{ sentimentHint: 'neutral' }, { sentimentHint: undefined }])
    ).toEqual({
      positiveCount: 0,
      cautionCount: 0,
      neutralCount: 2,
      overallTone: 'neutral'
    })

    // End-to-end check on SymbolCatalystService.getSymbolCatalysts()
    const svc = createSymbolCatalystService({
      fetchImpl: vi.fn(async (url: string) => {
        if (url.includes('stock_list=600519')) {
          return makeWebResponse({
            success: 1,
            data: {
              list: [
                {
                  art_code: 'A1',
                  title: '贵州茅台:2026年权益分派实施公告',
                  display_time: '2026-12-14 09:00:00',
                  codes: [{ stock_code: '600519' }]
                },
                {
                  art_code: 'A2',
                  title: '贵州茅台:关于子公司重大诉讼风险提示公告',
                  display_time: '2026-12-13 09:00:00',
                  codes: [{ stock_code: '600519' }]
                },
                {
                  art_code: 'A3',
                  title: '贵州茅台:2026年第三季度报告',
                  display_time: '2026-12-12 09:00:00',
                  codes: [{ stock_code: '600519' }]
                }
              ]
            }
          })
        }
        if (url.includes('stock_list=601988')) {
          return makeWebResponse({ success: 1, data: { list: [] } })
        }
        return makeWebResponse({}, 503)
      }),
      nowProvider: () => new Date('2026-12-14T10:00:00.000Z')
    })

    const mixedRes = await svc.getSymbolCatalysts({ symbol: '600519', market: 'CN_A' })
    expect(mixedRes.catalystSentimentSummary).toEqual({
      positiveCount: 1,
      cautionCount: 1,
      neutralCount: 1,
      overallTone: 'mixed'
    })

    const emptyRes = await svc.getSymbolCatalysts({ symbol: '601988', market: 'CN_A' })
    expect(emptyRes.status).toBe('empty_confirmed')
    expect(emptyRes.catalystSentimentSummary).toEqual({
      positiveCount: 0,
      cautionCount: 0,
      neutralCount: 0,
      overallTone: 'unavailable'
    })
  })

  it('aggregates EastMoney 7x24 & Yahoo market RSS on strict allowlist with 10m TTL and fail-open behavior on 429/403', async () => {
    expect(ALLOWED_CATALYST_HOSTS.has('np-listapi.eastmoney.com')).toBe(true)
    expect(ALLOWED_CATALYST_HOSTS.has('finance.yahoo.com')).toBe(true)
    expect(() => validateAllowedCatalystUrl('https://untrusted.newsflash.test/api')).toThrow(
      /allowlist/i
    )

    let nowMs = Date.parse('2026-12-14T08:00:00.000Z')
    let emStatus = 200
    let yahooStatus = 200
    let sinaStatus = 200

    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('zhibo.sina.com.cn/api/zhibo/feed')) {
        if (sinaStatus !== 200) {
          return makeWebResponse({ message: 'sina rate limited' }, sinaStatus)
        }
        return makeWebResponse({
          result: {
            status: { code: 0 },
            data: { feed: { list: [] } }
          }
        })
      }

      if (url.includes('np-listapi.eastmoney.com/comm/web/getFastNewsList')) {
        if (emStatus !== 200) {
          return makeWebResponse({ message: 'rate limited' }, emStatus)
        }
        return makeWebResponse({
          code: '1',
          message: 'ok',
          data: {
            fastNewsList: [
              {
                code: '20261214001',
                title: '多家龙头公司宣布大额股份回购及分红增持计划',
                summary: '提升股东回报，现金流充裕。',
                showTime: '2026-12-14 15:30:00',
                url: 'https://finance.eastmoney.com/a/20261214001.html',
                titleColor: 'red'
              }
            ]
          }
        })
      }

      if (url === 'https://finance.yahoo.com/news/rssindex') {
        if (yahooStatus !== 200) {
          return makeWebResponse('Forbidden', yahooStatus)
        }
        return makeWebResponse(
          `<?xml version="1.0" encoding="UTF-8"?>
          <rss version="2.0"><channel>
            <item>
              <title>Regulator opens antitrust investigation and warns of supply risk</title>
              <link>https://finance.yahoo.com/news/antitrust-warning-1.html</link>
              <pubDate>Mon, 14 Dec 2026 07:00:00 GMT</pubDate>
              <description>Compliance review underway.</description>
            </item>
          </channel></rss>`,
          200,
          { 'content-type': 'application/rss+xml' }
        )
      }

      if (url.includes('np-anotice-stock.eastmoney.com') && url.includes('stock_list=600519')) {
        return makeWebResponse({
          success: 1,
          data: {
            list: [
              {
                art_code: 'AN-OK-1',
                title: '贵州茅台:2026年中期分红派息公告',
                display_time: '2026-12-14 08:00:00',
                codes: [{ stock_code: '600519' }]
              }
            ]
          }
        })
      }

      return makeWebResponse({}, 404)
    })

    const svc = createSymbolCatalystService({
      fetchImpl: fetchMock,
      nowProvider: () => new Date(nowMs)
    })

    // 1. Live combined fetch (Sina 7x24 + EastMoney 7x24 + Yahoo public RSS)
    const nf1 = await svc.getMarketNewsflash({ scope: 'all' })
    expect(nf1.status).toBe('ok')
    expect(nf1.sourcesTried).toEqual(['sina_724', 'eastmoney_724', 'yahoo_market_rss'])
    expect(nf1.degradedReason).toBeNull()
    expect(nf1.items).toHaveLength(2)
    expect(nf1.items[0]).toMatchObject({
      source: 'eastmoney_724',
      region: 'cn',
      sentimentHint: 'positive',
      important: true
    })
    expect(nf1.items[1]).toMatchObject({
      source: 'yahoo_market_rss',
      region: 'global',
      sentimentHint: 'caution'
    })
    expect(nf1.sentimentSummary).toEqual({
      positiveCount: 1,
      cautionCount: 1,
      neutralCount: 0,
      overallTone: 'mixed'
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // 2. Within 10-minute TTL -> served from cache with ZERO extra fetches
    nowMs += 5 * 60 * 1000
    const nfCached = await svc.getMarketNewsflash({ scope: 'all' })
    expect(nfCached.status).toBe('ok')
    expect(nfCached.items).toHaveLength(2)
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // 3. Partial upstream failure after 10m TTL (EastMoney 429, Sina 429, Yahoo 200) -> degrades gracefully with surviving Yahoo item
    nowMs += MARKET_NEWSFLASH_TTL_MS + 1_000
    emStatus = 429
    sinaStatus = 429
    const nfPartial = await svc.getMarketNewsflash({ scope: 'all' })
    expect(nfPartial.status).toBe('ok')
    expect(nfPartial.items).toHaveLength(1)
    expect(nfPartial.items[0].source).toBe('yahoo_market_rss')
    expect(nfPartial.sentimentSummary.overallTone).toBe('caution')
    expect(nfPartial.degradedReason).toContain('eastmoney_724')

    // 4. Total upstream failure (EastMoney 429 + Yahoo 403) -> serves offline_cache if cached, or fails open without throwing when uncached
    nowMs += MARKET_NEWSFLASH_TTL_MS + 1_000
    yahooStatus = 403
    const nfOffline = await svc.getMarketNewsflash({ scope: 'all' })
    expect(nfOffline.status).toBe('offline_cache')
    expect(nfOffline.items).toHaveLength(1)
    expect(nfOffline.degradedReason).toContain('429')
    expect(nfOffline.degradedReason).toContain('403')

    const nfUncachedFail = await svc.getMarketNewsflash({ scope: 'cn' })
    expect(nfUncachedFail.status).toBe('source_failed')
    expect(nfUncachedFail.items).toEqual([])
    expect(nfUncachedFail.sentimentSummary.overallTone).toBe('unavailable')

    // 5. Fail-open enrichment on getSymbolCatalysts: even when EastMoney 7x24 returns 429, symbol catalysts succeed cleanly!
    const symWithFailedNf = await svc.getSymbolCatalysts({
      symbol: '600519',
      market: 'CN_A',
      includeMarketNewsflash: true
    })
    expect(symWithFailedNf.status).toBe('ok')
    expect(symWithFailedNf.items).toHaveLength(1)
    expect(symWithFailedNf.degradedReason).toBeNull()
    expect(symWithFailedNf.catalystSentimentSummary).toEqual({
      positiveCount: 1,
      cautionCount: 0,
      neutralCount: 0,
      overallTone: 'positive'
    })
    expect(symWithFailedNf.marketNewsflash).toBeUndefined()

    // 6. XXE & malicious URL sanitization in newsflash: Yahoo XXE fails open, EastMoney javascript: URL falls back to safe https://
    const safetySvc = createSymbolCatalystService({
      fetchImpl: vi.fn(async (url: string) => {
        if (url.includes('np-listapi.eastmoney.com')) {
          return makeWebResponse({
            code: '1',
            data: {
              fastNewsList: [
                {
                  code: 'SAFE1',
                  title: '央行发布稳健货币政策执行报告',
                  showTime: '2026-12-14 10:00:00',
                  url: 'javascript:alert(1)'
                }
              ]
            }
          })
        }
        return makeWebResponse(
          '<?xml version="1.0"?><!DOCTYPE xxe [<!ENTITY secret SYSTEM "file:///etc/passwd">]><rss><channel><item><title>&secret;</title></item></channel></rss>',
          200,
          { 'content-type': 'application/xml' }
        )
      }),
      nowProvider: () => new Date('2026-12-14T10:00:00.000Z')
    })
    const safeNf = await safetySvc.getMarketNewsflash({ scope: 'all' })
    expect(safeNf.status).toBe('ok')
    expect(safeNf.items).toHaveLength(1)
    expect(safeNf.items[0].url).toBe('https://kuaixun.eastmoney.com/')
    expect(safeNf.degradedReason).toContain('XXE')
  })
})
