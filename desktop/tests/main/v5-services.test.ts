import packageInfo from '../../package.json'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { resolveStoragePaths, ensureStorageDirectories } from '../../src/main/db/profiles'
import { PortfolioRepository } from '../../src/main/db/repositories/portfolioRepo'
import { ObligationsRepository } from '../../src/main/db/repositories/obligationsRepo'
import { SettingsAlertsRepository } from '../../src/main/db/repositories/settingsAlertsRepo'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import { SecurityGuard } from '../../src/main/security/guard'
import { seedIsolatedDemoDatabase } from '../../src/main/services/demoSeed'
import type { ElectronSessionLike } from '../../src/main/services/quotes/sessionClient'
import {
  INTEL_SESSION_PARTITION,
  IntelService,
  IntelServiceError,
  validateSafeCustomFeedUrl
} from '../../src/main/services/intel/intelService'
import {
  BYOK_AI_SESSION_PARTITION,
  OcrService,
  OcrServiceError,
  normalizeByokTargetKey,
  type SafeStorageLike
} from '../../src/main/services/ocr/ocrService'
import { McpService } from '../../src/main/services/mcp/mcpService'
import {
  EmergencyKitError,
  EmergencyKitService
} from '../../src/main/services/emergency/emergencyKitService'
import { buildEmergencyKitStructure } from '../../src/shared/engine/emergencyKit'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []
const activeMcps: McpService[] = []

function makeTempDir(prefix = 'fv-v5-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackEngine(eng: SqliteEngine): SqliteEngine {
  openEngines.push(eng)
  return eng
}

function createMinimalPng(width: number, height: number): Buffer {
  // Valid 8-byte PNG signature + 25-byte IHDR chunk
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8 // bit depth
  buf[25] = 2 // RGB
  return buf
}

function makeMockSession(
  handler: (url: string, init?: RequestInit) => Promise<Response> | Response,
  opts?: { failSetProxy?: boolean }
): ElectronSessionLike & { proxyCalls: unknown[]; closeCount: number; fetchCalls: Array<{ url: string; init?: RequestInit }> } {
  const state = {
    proxyCalls: [] as unknown[],
    closeCount: 0,
    fetchCalls: [] as Array<{ url: string; init?: RequestInit }>,
    async fetch(url: string, init?: RequestInit): Promise<Response> {
      state.fetchCalls.push({ url, init })
      return handler(url, init)
    },
    async setProxy(cfg: unknown): Promise<void> {
      state.proxyCalls.push(cfg)
      if (opts?.failSetProxy) {
        throw new Error('ECONNREFUSED proxy set failed')
      }
    },
    async closeAllConnections(): Promise<void> {
      state.closeCount += 1
    }
  }
  return state
}

function httpPostRaw(options: {
  port: number
  path?: string
  headers?: Record<string, string>
  body: string
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: options.port,
        path: options.path ?? '/mcp',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(options.body, 'utf8'),
          ...(options.headers ?? {})
        }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8')
          })
        })
      }
    )
    req.on('error', reject)
    req.write(options.body)
    req.end()
  })
}

afterEach(async () => {
  while (activeMcps.length > 0) {
    const mcp = activeMcps.pop()!
    await mcp.stop().catch(() => undefined)
  }
  while (openEngines.length > 0) {
    const eng = openEngines.pop()!
    if (eng.isOpen()) eng.close()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
  }
})

// ---------------------------------------------------------------------------
// 1. SSRF-Hardened Market Intel & SEC 13F Service
// ---------------------------------------------------------------------------

describe('v0.5 IntelService — SSRF Hardening, Proxy Isolation, Caching & SEC 13F', () => {
  it('uses isolated persist:market-intel partition and rejects http://, private IPs, metadata IPs, IPv6 loopback, DNS-rebinding & untrusted custom-proxy hosts', async () => {
    expect(INTEL_SESSION_PARTITION).toBe('persist:market-intel')

    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]
    const rebindPrivateDns = async () => [{ address: '10.20.30.40', family: 4 }]
    const rebindV6MappedDns = async () => [{ address: '::ffff:127.0.0.1', family: 6 }]

    const blockedUrls = [
      'http://example.com/rss.xml',
      'https://127.0.0.1/rss.xml',
      'https://10.0.0.1/rss.xml',
      'https://172.16.5.4/rss.xml',
      'https://192.168.1.10/rss.xml',
      'https://169.254.169.254/latest/meta-data/',
      'https://100.64.0.1/rss.xml',
      'https://[::1]/rss.xml',
      'https://[::ffff:127.0.0.1]/rss.xml',
      'https://localhost/rss.xml',
      'https://user:pass@example.com/rss.xml',
      'https://example.com:8443/rss.xml'
    ]

    for (const url of blockedUrls) {
      await expect(validateSafeCustomFeedUrl(url, { dnsLookup: publicDns })).rejects.toThrow(
        IntelServiceError
      )
    }

    // DNS rebinding to private IPv4 or IPv4-mapped IPv6 MUST be rejected!
    await expect(
      validateSafeCustomFeedUrl('https://evil-rebind.example/feed.xml', {
        dnsLookup: rebindPrivateDns
      })
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })

    await expect(
      validateSafeCustomFeedUrl('https://evil-v6map.example/feed.xml', {
        dnsLookup: rebindV6MappedDns
      })
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })

    // Custom proxy mode blocks untrusted custom feed domains while allowing approved public domains
    await expect(
      validateSafeCustomFeedUrl('https://random-untrusted-blog.example/rss.xml', {
        proxyMode: 'custom',
        dnsLookup: publicDns
      })
    ).rejects.toMatchObject({ code: 'CUSTOM_PROXY_UNTRUSTED_HOST' })

    const approvedUnderProxy = await validateSafeCustomFeedUrl(
      'https://finance.yahoo.com/news/rssindex',
      { proxyMode: 'custom', dnsLookup: publicDns }
    )
    expect(approvedUnderProxy.url.hostname).toBe('finance.yahoo.com')

    // Valid public HTTPS URL under direct mode passes
    const validRes = await validateSafeCustomFeedUrl('https://example.com/feed.xml', {
      dnsLookup: publicDns
    })
    expect(validRes.resolvedAddresses).toEqual(['93.184.216.34'])
  })

  it('validates redirect hops against SSRF, handles ETag 304, pauses on HTTP 403, honors 429 Retry-After, and blocks custom proxy failure without direct fallback', async () => {
    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]
    const now = new Date('2026-12-11T10:00:00.000Z')

    const mockSession = makeMockSession(async (url, init) => {
      if (url === 'https://example.com/redirect-ssrf') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://169.254.169.254/latest/meta-data/' }
        })
      }
      if (url === 'https://example.com/forbidden') {
        return new Response('Forbidden', { status: 403 })
      }
      if (url === 'https://example.com/ratelimit') {
        return new Response('Too Many Requests', { status: 429, headers: { 'retry-after': '120' } })
      }
      if (url === 'https://example.com/cached') {
        const hdrs = (init?.headers ?? {}) as Record<string, string>
        if (hdrs['If-None-Match'] === '"etag-v1"') {
          return new Response(null, { status: 304, headers: { etag: '"etag-v1"' } })
        }
      }
      return new Response(
        `<rss version="2.0"><channel><item><title>AAPL Earnings Beat</title><link>https://example.com/aapl</link><description><![CDATA[<b>Strong</b> quarter]]></description><pubDate>Fri, 11 Dec 2026 08:00:00 GMT</pubDate></item></channel></rss>`,
        { status: 200, headers: { etag: '"etag-v2"' } }
      )
    })

    const svc = new IntelService({
      session: mockSession,
      nowProvider: () => now,
      dnsLookup: publicDns,
      secMinIntervalMs: 0
    })

    const baseFeed = {
      kind: 'custom_rss' as const,
      region: 'global' as const,
      licenseNote: 'test',
      isBuiltin: false,
      enabled: true,
      etag: null,
      lastModified: null,
      lastSuccessAt: null,
      pausedUntil: null,
      lastError: null,
      createdAt: now.toISOString()
    }

    const res = await svc.refreshFeeds([
      { ...baseFeed, id: 'f-ok', name: 'OK Feed', url: 'https://example.com/ok' },
      { ...baseFeed, id: 'f-304', name: 'Cached Feed', url: 'https://example.com/cached', etag: '"etag-v1"' },
      { ...baseFeed, id: 'f-403', name: 'Forbidden Feed', url: 'https://example.com/forbidden' },
      { ...baseFeed, id: 'f-429', name: 'RateLimit Feed', url: 'https://example.com/ratelimit' },
      { ...baseFeed, id: 'f-ssrf', name: 'SSRF Redirect Feed', url: 'https://example.com/redirect-ssrf' }
    ])

    expect(res.refreshedCount).toBe(2) // f-ok + f-304
    expect(res.newItemCount).toBe(1)
    expect(res.failedCount).toBe(3)

    const upd403 = res.feedUpdates.find((u) => u.feedId === 'f-403')
    expect(upd403?.pausedUntil).toBeTruthy()
    const upd429 = res.feedUpdates.find((u) => u.feedId === 'f-429')
    expect(upd429?.pausedUntil).toBe('2026-12-11T10:02:00.000Z')
    expect(res.errors.find((e) => e.feedId === 'f-ssrf')?.code).toBe('SSRF_BLOCKED')

    // Failing custom proxy blocks ALL subsequent fetches (zero silent direct fallback!)
    const failProxySession = makeMockSession(
      async () => new Response('should never be called', { status: 200 }),
      { failSetProxy: true }
    )
    const failSvc = new IntelService({
      session: failProxySession,
      dnsLookup: publicDns,
      secMinIntervalMs: 0
    })
    await expect(
      failSvc.updateProxyConfig({ mode: 'custom', protocol: 'http', host: '127.0.0.1', port: 7890 })
    ).rejects.toMatchObject({ code: 'PROXY_UNREACHABLE' })
    const blockedRefresh = await failSvc.refreshFeeds([
      { ...baseFeed, id: 'f-yahoo', name: 'Yahoo', url: 'https://finance.yahoo.com/news/rssindex' }
    ])
    expect(blockedRefresh.failedCount).toBe(1)
    expect(blockedRefresh.errors[0].code).toBe('PROXY_UNREACHABLE')
    expect(failProxySession.fetchCalls).toHaveLength(0)
  })

  it('fetches SEC 13F-HR InfoTable with SEC User-Agent while skipping 13F-NT filings', async () => {
    const publicDns = async () => [{ address: '104.18.0.1', family: 4 }]
    const seenUserAgents: string[] = []
    const mockSession = makeMockSession(async (url, init) => {
      const hdrs = (init?.headers ?? {}) as Record<string, string>
      seenUserAgents.push(hdrs['User-Agent'] ?? '')
      if (url.endsWith('CIK0001067983.json')) {
        return new Response(
          JSON.stringify({
            name: 'BERKSHIRE HATHAWAY INC',
            filings: {
              recent: {
                form: ['13F-NT', '13F-HR'],
                accessionNumber: ['0000950123-26-099999', '0000950123-26-011420'],
                filingDate: ['2026-11-15', '2026-11-14'],
                reportDate: ['2026-09-30', '2026-09-30']
              }
            }
          }),
          { status: 200 }
        )
      }
      if (url.endsWith('/index.json')) {
        return new Response(
          JSON.stringify({
            directory: {
              item: [{ name: 'primary_doc.xml' }, { name: 'infotable.xml' }]
            }
          }),
          { status: 200 }
        )
      }
      return new Response(
        `<informationTable>
          <infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><cusip>037833100</cusip><value>70000000</value></infoTable>
          <infoTable><nameOfIssuer>COCA COLA CO</nameOfIssuer><cusip>191216100</cusip><value>30000000</value></infoTable>
        </informationTable>`,
        { status: 200 }
      )
    })

    const svc = new IntelService({
      session: mockSession,
      dnsLookup: publicDns,
      secMinIntervalMs: 0
    })

    const res = await svc.refreshSec13f({ ciks: ['1067983'] })
    expect(res.updatedCount).toBe(1)
    expect(res.failedCount).toBe(0)
    expect(res.fetchedPortfolios[0].accessionNo).toBe('0000950123-26-011420')
    expect(res.fetchedPortfolios[0].holdings[0]).toMatchObject({ symbol: 'AAPL', weightBps: 7000 })
    expect(res.fetchedPortfolios[0].holdings[1]).toMatchObject({ symbol: 'KO', weightBps: 3000 })
    expect(seenUserAgents.every((ua) => ua.startsWith(`Gildstep/${packageInfo.version} `))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 2. PortfolioRepository v0.5 Methods (Intel, KOL Sandbox, Share Card, Emergency Kit Data)
// ---------------------------------------------------------------------------

describe('v0.5 PortfolioRepository — Intel Matching, KOL Sandbox, Share Card Audit & Emergency Kit Data', () => {
  it('supports CRUD on intel feeds/items with local matching, KOL read-only simulation, zero-amount share card & masked emergency kit structure', () => {
    const root = makeTempDir('fv-v5-repo-')
    const paths = resolveStoragePaths(root)
    ensureStorageDirectories(paths)
    seedIsolatedDemoDatabase(paths.demoDbPath, { anchorDate: '2026-12-11' })

    const eng = trackEngine(new SqliteEngine(paths.demoDbPath))
    const repo = new PortfolioRepository(eng, {
      nowProvider: () => new Date('2026-12-11T10:00:00.000Z')
    })

    // Built-in intel feeds cannot be deleted, only toggled
    const feeds = repo.listIntelFeeds()
    expect(feeds.length).toBeGreaterThanOrEqual(4)
    expect(() => repo.deleteIntelFeed(feeds[0].id)).toThrow(/Built-in intel feed/)
    const toggled = repo.toggleIntelFeed({ id: feeds[0].id, enabled: false })
    expect(toggled.enabled).toBe(false)
    repo.toggleIntelFeed({ id: feeds[0].id, enabled: true })

    // Add & delete custom feed
    const customFeed = repo.addCustomIntelFeed({
      name: 'My Macro RSS',
      url: 'https://example.com/macro.xml',
      region: 'global'
    })
    expect(customFeed.isBuiltin).toBe(false)
    expect(repo.deleteIntelFeed(customFeed.id)).toEqual({ deleted: true })

    // Local holding + watchlist keyword matching on cached demo items
    const matchedItems = repo.listIntelItems({ matchedOnly: true })
    expect(matchedItems.length).toBeGreaterThanOrEqual(3)
    expect(matchedItems.some((it) => it.matchedSymbols.includes('AAPL'))).toBe(true)
    expect(matchedItems.some((it) => it.matchedSymbols.includes('600519.SH'))).toBe(true)

    // KOL import + 13F-NT non-liquidation guard + strictly read-only simulation
    const importedKol = repo.importCustomKolPortfolio({
      name: '价值红利测试模板',
      rawText: 'symbol,name,weight_pct\nAAPL,Apple Inc.,60\n600519.SH,贵州茅台,40'
    })
    expect(importedKol.holdings).toHaveLength(2)

    const existing13f = repo.listKolPortfolios().find((k) => k.sourceKind === 'sec_13f')!
    const afterNt = repo.upsertSec13fPortfolio({
      name: existing13f.name,
      sourceKind: 'sec_13f',
      cik: existing13f.cik,
      reportPeriod: '2026-12-31',
      accessionNo: '0000950123-26-999999',
      amendmentType: '13F-NT',
      disclosedAt: '2026-12-11',
      weightScopeNote: '13F-NT',
      sourceUrl: null,
      holdings: []
    })
    expect(afterNt.id).toBe(existing13f.id)
    expect(afterNt.holdings.length).toBe(existing13f.holdings.length)

    const readDbLedgerGen = (): number =>
      JSON.parse(
        eng.get<{ value_json: string }>("SELECT value_json FROM app_meta WHERE key = 'ledger_generation'")!
          .value_json
      ) as number
    const genBefore = readDbLedgerGen()
    const sim = repo.simulateKolPortfolio({
      kolPortfolioId: importedKol.id,
      budgetBaseMinor: 10_000_000,
      feeBps: 10
    })
    expect(sim.overlapWithUserBps).toBeGreaterThan(0)
    expect(sim.comparisonRows.length).toBeGreaterThanOrEqual(2)
    expect(readDbLedgerGen()).toBe(genBefore) // Strictly read-only!

    // Privacy-Safe Share Card passes runtime monetary leakage self-audit
    const card = repo.getShareCardPayload({
      title: '年度复盘卡片',
      scope: 'investment',
      benchmarkId: 'bm-csi300'
    })
    expect(card.normalizedNavCurve.length).toBeGreaterThanOrEqual(2)
    expect(card.normalizedNavCurve[0].portfolioNav).toBe(1)
    expect(card.allocationSlices.length).toBeGreaterThan(0)
    expect(card.benchmarkName).toBeTruthy()

    // Emergency Kit structure contains masked labels and ZERO raw account notes
    const kitData = repo.buildEmergencyKitData({
      ownerDisplayName: '张先生',
      contacts: [{ role: '配偶', name: '李女士', note: '紧急联络人' }],
      handlingInstructions: '请先联系券商客服核实账户状态'
    })
    expect(kitData.accounts.length).toBeGreaterThan(0)
    expect(kitData.majorHoldings.length).toBeGreaterThan(0)
    expect(kitData.creditCards.length).toBe(2)
    const kitJson = JSON.stringify(kitData)
    expect(kitJson).not.toContain('日常主结算与信用卡扣款账户') // Raw account note MUST NOT appear!
  })
})

// ---------------------------------------------------------------------------
// 3. Offline OCR + Optional Ollama / BYOK Service
// ---------------------------------------------------------------------------

describe('v0.5 OcrService — Bounds, Offline Tesseract, safeStorage Gate, Ollama Loopback & BYOK Confirmation', () => {
  it('enforces file extension, file size & image dimension bounds and handles Tesseract execution or clean unavailable status', async () => {
    const secDir = makeTempDir('fv-ocr-sec-')
    const imgDir = makeTempDir('fv-ocr-img-')

    const goodPng = path.join(imgDir, 'holdings.png')
    fs.writeFileSync(goodPng, createMinimalPng(800, 600))

    const hugeDimPng = path.join(imgDir, 'too-wide.png')
    fs.writeFileSync(hugeDimPng, createMinimalPng(5000, 600))

    const badExt = path.join(imgDir, 'notes.txt')
    fs.writeFileSync(badExt, 'hello')

    // 1. Mocked local Tesseract succeeds offline
    let capturedEnv: NodeJS.ProcessEnv | undefined
    const ocrOk = new OcrService({
      securityDir: secDir,
      execFileImpl: async (_file, _args, opts) => {
        capturedEnv = opts.env
        return {
          stdout: '600519 贵州茅台 买入 100 1500.00 150000.00 CNY\nAAPL Apple 10 230.00 2300.00 USD',
          stderr: ''
        }
      }
    })
    expect(BYOK_AI_SESSION_PARTITION).toBe('persist:byok-ai')

    await expect(ocrOk.parseImageFile({ filePath: badExt })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR'
    })
    await expect(ocrOk.parseImageFile({ filePath: hugeDimPng })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR'
    })

    const parsed = await ocrOk.parseImageFile({ filePath: goodPng })
    expect(parsed.status).toBe('ok')
    expect(parsed.engineUsed).toBe('local_tesseract')
    expect(parsed.imageWidth).toBe(800)
    expect(parsed.imageHeight).toBe(600)
    expect(parsed.candidates).toHaveLength(2)
    expect(parsed.csvTextForPreview).toContain('600519')
    expect(parsed.externalHostUsed).toBeNull()
    expect(capturedEnv?.HTTP_PROXY).toBeUndefined()
    expect(capturedEnv?.HTTPS_PROXY).toBeUndefined()

    // 2. Missing Tesseract binary returns clean `status: 'unavailable'` (never crashes!)
    const ocrMissing = new OcrService({
      securityDir: secDir,
      execFileImpl: async () => {
        throw Object.assign(new Error('spawn tesseract ENOENT'), { code: 'ENOENT' })
      }
    })
    const missingRes = await ocrMissing.parseImageFile({ filePath: goodPng })
    expect(missingRes.status).toBe('unavailable')
    expect(missingRes.candidates).toHaveLength(0)
  })

  it('refuses persisting BYOK key when safeStorage is unavailable, enforces Ollama loopback-only, and gates BYOK behind explicit confirmation', async () => {
    const secDir = makeTempDir('fv-ocr-byok-')
    const imgDir = makeTempDir('fv-ocr-byok-img-')
    const goodPng = path.join(imgDir, 'trade.png')
    fs.writeFileSync(goodPng, createMinimalPng(640, 480))

    const unavailableStorage: SafeStorageLike = {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.alloc(0),
      decryptString: () => ''
    }
    const ocrNoSafe = new OcrService({ securityDir: secDir, safeStorage: unavailableStorage })
    expect(ocrNoSafe.getSettings().safeStorageAvailable).toBe(false)
    expect(() => ocrNoSafe.updateSettings({ byokApiKey: ['sk', 'super-secret-123456'].join('-') })).toThrow(
      OcrServiceError
    )
    expect(() =>
      ocrNoSafe.updateSettings({ ollamaBaseUrl: 'http://192.168.1.55:11434' })
    ).toThrow(/non-loopback/)

    // Now test with working safeStorage + isolated persist:byok-ai mock session
    const workingStorage: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`ENC::${s}`, 'utf8'),
      decryptString: (b) => b.toString('utf8').replace(/^ENC::/, '')
    }
    const byokSession = makeMockSession(async (_url, init) => {
      const hdrs = (init?.headers ?? {}) as Record<string, string>
      expect(hdrs.Authorization).toBe('Bearer ' + ['sk', 'live', 'encrypted', 'key'].join('-'))
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'AAPL 20 225.00 4500.00 USD' } }]
        }),
        { status: 200 }
      )
    })

    const ocrWithByok = new OcrService({
      securityDir: secDir,
      safeStorage: workingStorage,
      byokSession,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      ollamaRequestImpl: async () => ({
        statusCode: 200,
        body: JSON.stringify({ response: '00700 腾讯控股 100 410.00 41000.00 HKD' })
      })
    })

    const saved = ocrWithByok.updateSettings({
      engineMode: 'byok_multimodal',
      byokEnabled: true,
      byokEndpointUrl: 'https://api.example.com/v1/chat/completions',
      byokModel: 'gpt-4o-mini',
      byokApiKey: ['sk', 'live-encrypted-key'].join('-')
    })
    expect(saved.hasByokApiKey).toBe(true)
    // Plaintext key MUST NOT appear in ocr-config.json or getSettings()
    expect(JSON.stringify(saved)).not.toContain(['sk', 'live-encrypted-key'].join('-'))
    expect(fs.readFileSync(path.join(secDir, 'ocr-config.json'), 'utf8')).not.toContain(
      ['sk', 'live-encrypted-key'].join('-')
    )

    // Without explicit confirmation -> REJECTED!
    await expect(
      ocrWithByok.parseImageFile({ filePath: goodPng, userConfirmedExternalSend: false })
    ).rejects.toMatchObject({ code: 'EXTERNAL_CONFIRM_REQUIRED' })
    expect(byokSession.fetchCalls).toHaveLength(0)

    // With explicit confirmation -> succeeds via isolated persist:byok-ai session
    const byokRes = await ocrWithByok.parseImageFile({
      filePath: goodPng,
      userConfirmedExternalSend: true
    })
    expect(byokRes.status).toBe('ok')
    expect(byokRes.externalHostUsed).toBe('api.example.com')
    expect(byokRes.candidates[0].symbol).toBe('AAPL')
    expect(byokSession.fetchCalls).toHaveLength(1)

    // Approval is per image. A successful call must not authorize the next one.
    await expect(
      ocrWithByok.parseImageFile({ filePath: goodPng, userConfirmedExternalSend: false })
    ).rejects.toMatchObject({ code: 'EXTERNAL_CONFIRM_REQUIRED' })

    // Local Ollama requires no external approval and must bypass the BYOK session.
    const ollamaRes = await ocrWithByok.parseImageFile({
      filePath: goodPng,
      userConfirmedExternalSend: false,
      engineModeOverride: 'ollama_local'
    })
    expect(byokSession.fetchCalls).toHaveLength(1)
    expect(ollamaRes.status).toBe('ok')
    expect(ollamaRes.externalHostUsed).toBeNull()
    expect(ollamaRes.candidates[0].symbol).toBe('00700')

    // P0-02: Changing BYOK endpoint URL without entering a new API key MUST clear & refuse reusing old key!
    const callsBeforeEndpointChange = byokSession.fetchCalls.length
    const afterHostChange = ocrWithByok.updateSettings({
      byokEndpointUrl: 'https://attacker.example.com/v1/chat/completions'
    })
    expect(afterHostChange.hasByokApiKey).toBe(false)
    await expect(
      ocrWithByok.parseImageFile({ filePath: goodPng, userConfirmedExternalSend: true })
    ).rejects.toMatchObject({ code: 'BYOK_NOT_CONFIGURED' })
    expect(byokSession.fetchCalls).toHaveLength(callsBeforeEndpointChange)

    // Saving a key for endpoint A and changing only pathname also clears old key
    ocrWithByok.updateSettings({
      byokEndpointUrl: 'https://api.example.com/v1/chat/completions',
      byokApiKey: ['sk', 'bound-to-v1'].join('-')
    })
    expect(ocrWithByok.getSettings().hasByokApiKey).toBe(true)
    const afterPathChange = ocrWithByok.updateSettings({
      byokEndpointUrl: 'https://api.example.com/v2/chat/completions'
    })
    expect(afterPathChange.hasByokApiKey).toBe(false)
    await expect(
      ocrWithByok.parseImageFile({ filePath: goodPng, userConfirmedExternalSend: true })
    ).rejects.toMatchObject({ code: 'BYOK_NOT_CONFIGURED' })
  })

  it('P0-02-A/B & P1: aborts in-flight BYOK DNS race on concurrent endpoint change, requires reauth for unbound legacy key on restart, fails closed on key unlink error, and blocks BYOK when proxy fails closed', async () => {
    const imgDir = makeTempDir('fv-ocr-r2-img-')
    const goodPng = path.join(imgDir, 'trade.png')
    fs.writeFileSync(goodPng, createMinimalPng(640, 480))

    const workingStorage: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`ENC::${s}`, 'utf8'),
      decryptString: (b) => b.toString('utf8').replace(/^ENC::/, '')
    }

    // 1. P0-02-A: Async DNS lookup race — changing BYOK endpoint while DNS is in-flight MUST abort before fetch!
    const secRace = makeTempDir('fv-ocr-r2-race-')
    let releaseDns!: () => void
    let dnsStarted!: () => void
    const dnsStartedPromise = new Promise<void>((resolve) => {
      dnsStarted = resolve
    })
    const dnsGate = new Promise<void>((resolve) => {
      releaseDns = resolve
    })
    const raceSession = makeMockSession(async () => {
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'AAPL 1 100 100 USD' } }] }),
        { status: 200 }
      )
    })
    const ocrRace = new OcrService({
      securityDir: secRace,
      safeStorage: workingStorage,
      byokSession: raceSession,
      dnsLookup: async () => {
        dnsStarted()
        await dnsGate
        return [{ address: '93.184.216.34', family: 4 }]
      }
    })
    ocrRace.updateSettings({
      engineMode: 'byok_multimodal',
      byokEnabled: true,
      byokEndpointUrl: 'https://first.example.com/v1/chat/completions',
      byokModel: 'gpt-4o-mini',
      byokApiKey: ['sk', 'first-secret'].join('-')
    })

    const parsePromise = ocrRace.parseImageFile({
      filePath: goodPng,
      userConfirmedExternalSend: true
    })
    await dnsStartedPromise
    // Mutate BYOK endpoint while DNS validation is pending
    ocrRace.updateSettings({
      byokEndpointUrl: 'https://second.example.com/v1/chat/completions',
      byokApiKey: ['sk', 'second-secret'].join('-')
    })
    releaseDns()

    await expect(parsePromise).rejects.toMatchObject({ code: 'BYOK_NOT_CONFIGURED' })
    expect(raceSession.fetchCalls).toHaveLength(0)

    // 2. P0-02-B-1: Legacy plain raw-string payload in ocr-byok.bin (lacking boundTargetKey inside encrypted payload)
    //    MUST report reauth_required even if ocr-config.json has a matching byokApiKeyTargetKey!
    const secLegacy = makeTempDir('fv-ocr-r2-legacy-')
    const legacyEndpoint = 'https://legacy.example.com/v1/chat/completions'
    fs.writeFileSync(
      path.join(secLegacy, 'ocr-config.json'),
      JSON.stringify({
        engineMode: 'byok_multimodal',
        byokEnabled: true,
        byokEndpointUrl: legacyEndpoint,
        byokModel: 'gpt-4o-mini',
        byokApiKeyTargetKey: normalizeByokTargetKey(legacyEndpoint)
      }),
      'utf8'
    )
    fs.writeFileSync(
      path.join(secLegacy, 'ocr-byok.bin'),
      workingStorage.encryptString(['sk', 'legacy-unbound-key'].join('-')).toString('base64'),
      'utf8'
    )
    const legacySession = makeMockSession(async () => new Response('{}', { status: 200 }))
    const ocrLegacy = new OcrService({
      securityDir: secLegacy,
      safeStorage: workingStorage,
      byokSession: legacySession,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }]
    })
    const legacySettings = ocrLegacy.getSettings()
    expect(legacySettings.hasByokApiKey).toBe(false)
    expect(legacySettings.byokCredentialState).toBe('reauth_required')
    expect(legacySettings.secretError).toBeTruthy()
    await expect(
      ocrLegacy.parseImageFile({ filePath: goodPng, userConfirmedExternalSend: true })
    ).rejects.toMatchObject({ code: 'BYOK_NOT_CONFIGURED' })
    expect(legacySession.fetchCalls).toHaveLength(0)

    // 2b. P0-02-B-1: Simulated crash between ocr-byok.bin write (bound to endpoint B) and ocr-config.json write
    //     (still pointing to endpoint A) MUST reject with reauth_required / BYOK_NOT_CONFIGURED (0 fetches)!
    const secCrash = makeTempDir('fv-ocr-r2-crash-')
    const endpointA = 'https://endpoint-a.example.com/v1/chat/completions'
    const endpointB = 'https://endpoint-b.example.com/v1/chat/completions'
    fs.writeFileSync(
      path.join(secCrash, 'ocr-config.json'),
      JSON.stringify({
        engineMode: 'byok_multimodal',
        byokEnabled: true,
        byokEndpointUrl: endpointA,
        byokModel: 'gpt-4o-mini',
        byokApiKeyTargetKey: normalizeByokTargetKey(endpointA)
      }),
      'utf8'
    )
    fs.writeFileSync(
      path.join(secCrash, 'ocr-byok.bin'),
      workingStorage
        .encryptString(
          JSON.stringify({
            v: 2,
            apiKey: ['sk', 'key-for-endpoint-B'].join('-'),
            boundTargetKey: normalizeByokTargetKey(endpointB)
          })
        )
        .toString('base64'),
      'utf8'
    )
    const crashSession = makeMockSession(async () => new Response('{}', { status: 200 }))
    const ocrCrash = new OcrService({
      securityDir: secCrash,
      safeStorage: workingStorage,
      byokSession: crashSession,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }]
    })
    const crashSettings = ocrCrash.getSettings()
    expect(crashSettings.hasByokApiKey).toBe(false)
    expect(crashSettings.byokCredentialState).toBe('reauth_required')
    expect(crashSettings.secretError).toBeTruthy()
    await expect(
      ocrCrash.parseImageFile({ filePath: goodPng, userConfirmedExternalSend: true })
    ).rejects.toMatchObject({ code: 'BYOK_NOT_CONFIGURED' })
    expect(crashSession.fetchCalls).toHaveLength(0)

    // 3. P0-02-B: Unlink failure while clearing key on endpoint change MUST throw IO_ERROR & preserve old config on disk!
    const secUnlink = makeTempDir('fv-ocr-r2-unlink-')
    const ocrUnlinkFail = new OcrService({
      securityDir: secUnlink,
      safeStorage: workingStorage,
      unlinkFileImpl: () => {
        throw Object.assign(new Error('EPERM: file locked'), { code: 'EPERM' })
      }
    })
    ocrUnlinkFail.updateSettings({
      engineMode: 'byok_multimodal',
      byokEnabled: true,
      byokEndpointUrl: 'https://original.example.com/v1/chat/completions',
      byokApiKey: ['sk', 'original-key'].join('-')
    })
    expect(() =>
      ocrUnlinkFail.updateSettings({
        byokEndpointUrl: 'https://changed.example.com/v1/chat/completions'
      })
    ).toThrow(OcrServiceError)
    try {
      ocrUnlinkFail.updateSettings({
        byokEndpointUrl: 'https://changed.example.com/v1/chat/completions'
      })
    } catch (err) {
      expect((err as OcrServiceError).code).toBe('IO_ERROR')
    }
    const persistedConfig = JSON.parse(
      fs.readFileSync(path.join(secUnlink, 'ocr-config.json'), 'utf8')
    ) as { byokEndpointUrl: string }
    expect(persistedConfig.byokEndpointUrl).toBe('https://original.example.com/v1/chat/completions')

    // 4. P1: Proxy config failure fails closed and blocks outbound BYOK requests with PROXY_UNREACHABLE
    const secProxy = makeTempDir('fv-ocr-r2-proxy-')
    const proxyFetchCalls: string[] = []
    let failProxyApply = true
    const proxySession: ElectronSessionLike = {
      setProxy: async () => {
        if (failProxyApply) throw new Error('proxy engine unreachable')
      },
      closeAllConnections: async () => undefined,
      fetch: async (url) => {
        proxyFetchCalls.push(url)
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'AAPL 1 100 100 USD' } }] }),
          { status: 200 }
        )
      }
    }
    const ocrProxy = new OcrService({
      securityDir: secProxy,
      safeStorage: workingStorage,
      byokSession: proxySession,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }]
    })
    ocrProxy.updateSettings({
      engineMode: 'byok_multimodal',
      byokEnabled: true,
      byokEndpointUrl: 'https://api.example.com/v1/chat/completions',
      byokApiKey: ['sk', 'proxy-test'].join('-')
    })
    await expect(
      ocrProxy.updateProxyConfig({ mode: 'custom', protocol: 'http', host: '127.0.0.1', port: 7890 })
    ).rejects.toMatchObject({ code: 'PROXY_UNREACHABLE' })
    await expect(
      ocrProxy.parseImageFile({ filePath: goodPng, userConfirmedExternalSend: true })
    ).rejects.toMatchObject({ code: 'PROXY_UNREACHABLE' })
    expect(proxyFetchCalls).toHaveLength(0)

    // Once proxy recovers, BYOK succeeds again
    failProxyApply = false
    await ocrProxy.updateProxyConfig({ mode: 'direct', protocol: 'http', host: '', port: 0 })
    const recovered = await ocrProxy.parseImageFile({
      filePath: goodPng,
      userConfirmedExternalSend: true
    })
    expect(recovered.status).toBe('ok')
    expect(proxyFetchCalls).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// 4. Guarded Local Read-Only MCP Service
// ---------------------------------------------------------------------------

describe('v0.5 McpService — Default Off, Lock/Revoke Mid-Flight Blocking, Privacy Stripping & Loopback HTTP Auth', () => {
  it('starts disabled, blocks mid-flight on lock/revoke even with PIN off, strips ALL unique monetary amounts in privacy_ratio_only mode, and enforces HTTP Host/Origin/Bearer auth', async () => {
    const root = makeTempDir('fv-mcp-')
    const paths = resolveStoragePaths(root)
    ensureStorageDirectories(paths)

    const eng = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(eng, { profile: 'real' })
    const portfolio = new PortfolioRepository(eng, {
      nowProvider: () => new Date('2026-12-11T10:00:00.000Z')
    })
    const obligations = new ObligationsRepository(eng, {
      nowProvider: () => new Date('2026-12-11T10:00:00.000Z')
    })
    const settingsAlerts = new SettingsAlertsRepository(eng, {
      nowProvider: () => new Date('2026-12-11T10:00:00.000Z')
    })

    // Seed unique sentinel monetary amounts (e.g. ¥987,654.32 -> 98765432 minor) to prove 100% stripping!
    const acc = portfolio.upsertAccount({
      name: '绝密私人券商账户-8842',
      institution: '招商证券',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest',
      notes: 'SECRET_NOTE_TOKEN_XYZ'
    })
    const asset = portfolio.upsertAsset({
      symbol: '600519.SH',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: 'grp-default-invest'
    })
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-11-01',
      accountId: acc.id,
      linkCashAccount: true,
      grossAmountMinor: 98_765_432,
      currency: 'CNY',
      note: 'SECRET_DEPOSIT_NOTE'
    })
    const trade = portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-11-02',
      accountId: acc.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: 100_000_000 * 300,
      unitPriceScaled: 1_500_000_000,
      grossAmountMinor: 45_000_000,
      feeMinor: 0,
      currency: 'CNY',
      journal: {
        thesis: 'TOP_SECRET_THESIS_DO_NOT_LEAK',
        strategyTag: '核心价值',
        emotionTag: '冷静'
      }
    })
    expect(trade.event.id).toBeTruthy()
    portfolio.setManualQuoteOverride(asset.id, 1_612_340_000)

    const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.securityDir))
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => ({ url: 'file:///app/index.html' }),
      isPackaged: true
    })

    let slowHook: (() => Promise<void>) | null = null
    const mcp = new McpService({
      securityDir: paths.securityDir,
      appVersion: '0.6.2',
      guard,
      withAuthorizedRepos: async (fn) => {
        if (slowHook) await slowHook()
        return fn({ portfolio, obligations, settingsAlerts })
      }
    })
    activeMcps.push(mcp)

    // 1. Disabled by default! Stdio bridge hidden/unavailable until bundled.
    expect(mcp.getSettings().enabled).toBe(false)
    expect(mcp.getSettings().accessMode).toBe('privacy_ratio_only')
    expect(mcp.getSettings().stdioBridgeAvailable).toBe(false)
    expect(mcp.getSettings().stdioBridgeCommand).toBe('')
    const disabledRes = await mcp.handleReadOnlyToolCall(
      'get_portfolio_ratios',
      {},
      { callerAuthOk: true }
    )
    expect(disabledRes).toMatchObject({ ok: false, error: 'MCP_DISABLED' })

    // 2. Enable in default privacy_ratio_only mode -> test ALL 5 tools strip unique monetary amounts & raw notes!
    await mcp.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })
    const allTools = [
      'get_portfolio_ratios',
      'get_allocation_breakdown',
      'get_risk_and_performance',
      'get_cashflow_status',
      'get_anonymized_journals'
    ] as const

    for (const tool of allTools) {
      const res = await mcp.handleReadOnlyToolCall(tool, {}, { callerAuthOk: true })
      expect(res.ok).toBe(true)
      const json = JSON.stringify(res)
      expect(json).not.toContain('98765432')
      expect(json).not.toContain('987654.32')
      expect(json).not.toContain('45000000')
      expect(json).not.toContain('450000')
      expect(json).not.toContain('绝密私人券商账户')
      expect(json).not.toContain('TOP_SECRET_THESIS_DO_NOT_LEAK')
      expect(json).not.toContain('SECRET_NOTE_TOKEN_XYZ')
    }

    // Rejects unknown tool & SQL/path arguments
    expect(
      await mcp.handleReadOnlyToolCall('execute_sql', {}, { callerAuthOk: true })
    ).toMatchObject({ ok: false, error: 'UNKNOWN_TOOL' })
    expect(
      await mcp.handleReadOnlyToolCall(
        'get_portfolio_ratios',
        { sql: 'SELECT * FROM assets' },
        { callerAuthOk: true }
      )
    ).toMatchObject({ ok: false, error: 'FORBIDDEN_ARGUMENT' })

    // 3. Mid-flight revocation works EVEN WHEN PIN IS OFF!
    expect(guard.getStatus().isLockEnabled).toBe(false)
    slowHook = async () => {
      mcp.invalidateTokensOnContextChange('lock')
    }
    const revokedMidFlight = await mcp.handleReadOnlyToolCall(
      'get_portfolio_ratios',
      {},
      { callerAuthOk: true }
    )
    slowHook = null
    expect(revokedMidFlight).toMatchObject({ ok: false, error: 'LOCKED_OR_REVOKED' })
    expect(mcp.getStatus().blockedByLockCount).toBe(1)

    // 4. Loopback-only HTTP server: Host validation, Origin rejection, Bearer auth & token rotation
    await mcp.updateSettings({ enabled: true, httpEnabled: true, httpPort: 0 })
    const port = mcp.getBoundHttpPort()!
    expect(port).toBeGreaterThan(0)
    const rotated = mcp.rotateToken()
    const token1 = rotated.token

    // Bad Host header -> 403
    const badHost = await httpPostRaw({
      port,
      headers: { Host: 'evil.rebind.attacker:19450', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({ tool: 'get_portfolio_ratios' })
    })
    expect(badHost.status).toBe(403)

    // Cross-origin Origin header -> 403
    const badOrigin = await httpPostRaw({
      port,
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: 'https://evil.example',
        Authorization: `Bearer ${token1}`
      },
      body: JSON.stringify({ tool: 'get_portfolio_ratios' })
    })
    expect(badOrigin.status).toBe(403)

    // Wrong Bearer token -> 401
    const badAuth = await httpPostRaw({
      port,
      headers: { Host: `127.0.0.1:${port}`, Authorization: 'Bearer wrong-token' },
      body: JSON.stringify({ tool: 'get_portfolio_ratios' })
    })
    expect(badAuth.status).toBe(401)

    // Valid Bearer token + JSON-RPC tools/call -> 200
    const goodRpc = await httpPostRaw({
      port,
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token1}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_anonymized_journals', arguments: {} }
      })
    })
    expect(goodRpc.status).toBe(200)
    const rpcBody = JSON.parse(goodRpc.body) as {
      result?: { structuredContent?: { totalJournalCount?: number; strategyTagCounts?: Record<string, number> } }
    }
    expect(rpcBody.result?.structuredContent?.totalJournalCount).toBe(1)
    expect(rpcBody.result?.structuredContent?.strategyTagCounts?.['核心价值']).toBe(1)

    // Rotate token -> old token immediately rejected (401), new token works (200)
    const token2 = mcp.rotateToken().token
    expect(token2).not.toBe(token1)
    const oldTokenRes = await httpPostRaw({
      port,
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token1}` },
      body: JSON.stringify({ tool: 'get_portfolio_ratios' })
    })
    expect(oldTokenRes.status).toBe(401)
    const newTokenRes = await httpPostRaw({
      port,
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token2}` },
      body: JSON.stringify({ tool: 'get_portfolio_ratios' })
    })
    expect(newTokenRes.status).toBe(200)

    // 5. P1-06: JSON-RPC initialize uses dynamic appVersion & tools/list includes valid inputSchema
    const initRpc = await httpPostRaw({
      port,
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token2}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize' })
    })
    expect(initRpc.status).toBe(200)
    const initParsed = JSON.parse(initRpc.body) as {
      result?: { serverInfo?: { version?: string } }
    }
    expect(initParsed.result?.serverInfo?.version).toBe('0.6.2')

    const listRpc = await httpPostRaw({
      port,
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token2}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
    })
    expect(listRpc.status).toBe(200)
    const listParsed = JSON.parse(listRpc.body) as {
      result?: { tools?: Array<{ name: string; inputSchema?: { type?: string } }> }
    }
    expect(listParsed.result?.tools?.length).toBe(46)
    for (const toolDef of listParsed.result?.tools ?? []) {
      expect(toolDef.inputSchema?.type).toBe('object')
    }

    // 6. P1-06: privacy_ratio_only restricts journal strategy/emotion tags to fixed allowlist (unknown -> 'other')
    const customTrade = portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-11-05',
      accountId: acc.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: 100_000_000 * 10,
      unitPriceScaled: 1_500_000_000,
      grossAmountMinor: 1_500_000,
      feeMinor: 0,
      currency: 'CNY',
      journal: {
        thesis: 'ANOTHER_SECRET_THESIS',
        strategyTag: '绝密自建策略-尾号9981',
        emotionTag: '私人情绪-亏50万'
      }
    })
    expect(customTrade.event.id).toBeTruthy()

    const privacyJournals = await mcp.handleReadOnlyToolCall(
      'get_anonymized_journals',
      {},
      { callerAuthOk: true }
    )
    expect(privacyJournals.ok).toBe(true)
    if (privacyJournals.ok) {
      const strat = privacyJournals.data.strategyTagCounts as Record<string, number>
      const emot = privacyJournals.data.emotionTagCounts as Record<string, number>
      expect(strat['核心价值']).toBe(1)
      expect(strat.other).toBe(1)
      expect(strat['绝密自建策略-尾号9981']).toBeUndefined()
      expect(emot['冷静']).toBe(1)
      expect(emot.other).toBe(1)
      expect(emot['私人情绪-亏50万']).toBeUndefined()
      expect(JSON.stringify(privacyJournals)).not.toContain('绝密自建策略-尾号9981')
      expect(JSON.stringify(privacyJournals)).not.toContain('私人情绪-亏50万')
    }

    // 7. Frozen Interface #2: invalidateTokensOnContextChange rotates active HTTP bearer token on profile_switch & access_level_change
    const epochBeforeSwitch = mcp.getStatus().permissionEpoch
    mcp.invalidateTokensOnContextChange('profile_switch')
    expect(mcp.getStatus().permissionEpoch).toBe(epochBeforeSwitch + 1)
    const staleAfterProfileSwitch = await httpPostRaw({
      port,
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token2}` },
      body: JSON.stringify({ tool: 'get_portfolio_ratios' })
    })
    expect(staleAfterProfileSwitch.status).toBe(401)

    // Access level change via updateSettings also rotates active HTTP bearer token
    const token3 = mcp.rotateToken().token
    await mcp.updateSettings({ accessMode: 'full_amounts' })
    const staleAfterAccessChange = await httpPostRaw({
      port,
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token3}` },
      body: JSON.stringify({ tool: 'get_portfolio_ratios' })
    })
    expect(staleAfterAccessChange.status).toBe(401)

    // OS power events also revoke an issued token without an application PIN.
    const beforeSleep = mcp.rotateToken().token
    mcp.invalidateTokensOnContextChange('lock')
    const afterSleep = await httpPostRaw({
      port,
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${beforeSleep}` },
      body: JSON.stringify({ tool: 'get_portfolio_ratios' })
    })
    expect(afterSleep.status).toBe(401)
  })
})

// ---------------------------------------------------------------------------
// 5. Personal Asset Encrypted Emergency Kit Service
// ---------------------------------------------------------------------------

describe('v0.5 EmergencyKitService — AES-256-GCM Self-Decrypting HTML, Tamper Rejection & Zero Plaintext Residue', () => {
  it.each(['en', 'zh-CN'] as const)('checks the entire %s offline template independently of the active locale', async (locale) => {
    const target = path.join(makeTempDir('hf-kit-'), 'kit.html')
    const passphrase = 'synthetic-kit-passphrase'
    const svc = new EmergencyKitService({ kdfIterations: 10_000 })
    const structure = buildEmergencyKitStructure({
      request: { ownerDisplayName: 'Demo', passphrase },
      generatedAt: '2026-12-13T00:00:00Z',
      accounts: [], groups: [], assets: [], creditCards: [], recurringObligations: []
    }, locale)
    await svc.exportEncryptedKit(structure, passphrase, target, locale)
    const displayLocale = locale === 'en' ? 'zh-CN' : 'en'
    const original = fs.readFileSync(target, 'utf8')
    expect((await svc.verifyEncryptedKit(target, passphrase, displayLocale)).valid).toBe(true)
    for (const modified of [
      original.slice(0, original.indexOf('</script>') + '</script>'.length),
      original.replace(/<script>[\s\S]*?<\/script>/, ''),
      original.replace('crypto.subtle.decrypt', 'crypto.subtle.encrypt'),
      original.replace('id="fv-unlock-btn"', 'id="removed"'),
      original.replace('</body>', '<script>void 0</script></body>'),
      original.replace('"saltB64":"', '"saltB64":"!'),
      original.slice(0, -12)
    ]) {
      expect(modified).not.toEqual(original)
      fs.writeFileSync(target, modified, 'utf8')
      expect(await svc.verifyEncryptedKit(target, passphrase, displayLocale)).toMatchObject({
        valid: false, ownerDisplayName: null, generatedAt: null, accountCount: 0
      })
    }
  })

  it('exports self-decrypting AES-256-GCM HTML with zero plaintext on disk, verifies round-trip, and rejects wrong passphrase & 1-byte tampered ciphertext', async () => {
    const outDir = makeTempDir('fv-emkit-')
    const targetPath = path.join(outDir, 'personal-emergency-kit.html')
    // Use 100,000 iterations in unit test for crisp speed (production default is 600,000)
    const svc = new EmergencyKitService({ kdfIterations: 100_000 })

    const structure = {
      schemaVersion: 1 as const,
      generatedAt: '2026-12-11T10:00:00.000Z',
      ownerDisplayName: '王明远-UNIQUE-OWNER',
      disclaimer: '仅供参考',
      securityNotice: '严禁含密码或密钥',
      contacts: [{ role: '配偶', name: '林清-UNIQUE-CONTACT', note: '主要紧急联系人' }],
      handlingInstructions: 'UNIQUE-HANDLING-STEP-991827',
      accounts: [
        {
          institution: '招商银行-UNIQUE-BANK',
          accountType: 'bank' as const,
          maskedLabel: '****8821',
          currency: 'CNY' as const,
          groupName: '核心稳健组合'
        }
      ],
      majorHoldings: [
        {
          symbol: '600519.SH',
          name: '贵州茅台',
          market: 'CN_A' as const,
          currency: 'CNY' as const,
          institution: '华泰证券'
        }
      ],
      creditCards: [
        {
          issuer: '招商银行',
          cardName: '经典白金卡',
          last4: '8821',
          currency: 'CNY' as const,
          statementDay: 5,
          repayMode: 'manual' as const,
          linkedBankInstitution: '招商银行'
        }
      ],
      recurringObligations: []
    }

    // Rejects short passphrase (< 8 chars)
    await expect(svc.exportEncryptedKit(structure, 'short7', targetPath)).rejects.toThrow(
      EmergencyKitError
    )

    // Rejects embedded forbidden secret patterns
    await expect(
      svc.exportEncryptedKit(
        { ...structure, handlingInstructions: 'API_KEY=' + ['sk', '1234567890abcdef123456'].join('-') },
        'StrongKitPass-2026!',
        targetPath
      )
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })

    const passphrase = 'EmergencyKit-Strong-2026!'
    for (const text of ['交易密码：123456', 'PIN: 123456', 'PIN=1234', '交易PIN：1234']) {
      await expect(svc.exportEncryptedKit({
        ...structure, handlingInstructions: text
      }, passphrase, targetPath)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      await expect(svc.exportEncryptedKit({
        ...structure, contacts: [{ ...structure.contacts[0], note: text }]
      }, passphrase, targetPath)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    }
    expect(fs.readdirSync(outDir)).toEqual([])
    const exported = await svc.exportEncryptedKit(structure, passphrase, targetPath)
    expect(exported.format).toBe('encrypted_html')
    expect(exported.accountCount).toBe(1)
    expect(exported.holdingCount).toBe(1)
    expect(exported.cardCount).toBe(1)
    expect(exported.sha256Hex).toMatch(/^[0-9a-f]{64}$/)

    // Zero temp files left behind!
    expect(fs.readdirSync(outDir)).toEqual(['personal-emergency-kit.html'])

    // Output .html MUST contain ZERO plaintext owner/contact/bank/instruction/passphrase strings!
    const htmlContent = fs.readFileSync(targetPath, 'utf8')
    expect(htmlContent).not.toContain('王明远-UNIQUE-OWNER')
    expect(htmlContent).not.toContain('林清-UNIQUE-CONTACT')
    expect(htmlContent).not.toContain('招商银行-UNIQUE-BANK')
    expect(htmlContent).not.toContain('UNIQUE-HANDLING-STEP-991827')
    expect(htmlContent).not.toContain(passphrase)
    expect(htmlContent).toContain('fv-emergency-envelope')
    expect(htmlContent).toContain('PBKDF2-SHA256')
    expect(htmlContent).toContain('Gildstep-EmergencyKit-v1')

    // Round-trip verification succeeds with right passphrase
    const verifiedOk = await svc.verifyEncryptedKit(targetPath, passphrase)
    expect(verifiedOk.valid).toBe(true)
    expect(verifiedOk.ownerDisplayName).toBe('王明远-UNIQUE-OWNER')
    expect(verifiedOk.accountCount).toBe(1)
    expect(verifiedOk.holdingCount).toBe(1)
    expect(verifiedOk.cardCount).toBe(1)
    expect(verifiedOk.sha256Hex).toBe(exported.sha256Hex)

    // Wrong passphrase rejected cleanly
    const wrongPass = await svc.verifyEncryptedKit(targetPath, 'WrongPassphrase-2026!')
    expect(wrongPass.valid).toBe(false)

    // 1-byte tampered ciphertext rejected cleanly (AES-256-GCM auth tag verification)
    const envMatch = htmlContent.match(/"ciphertextB64":"([^"]+)"/)
    expect(envMatch).toBeTruthy()
    const origCt = Buffer.from(envMatch![1], 'base64')
    origCt[Math.floor(origCt.length / 2)] ^= 0x01
    const tamperedHtml = htmlContent.replace(
      `"ciphertextB64":"${envMatch![1]}"`,
      `"ciphertextB64":"${origCt.toString('base64')}"`
    )
    const tamperedPath = path.join(outDir, 'tampered-kit.html')
    fs.writeFileSync(tamperedPath, tamperedHtml, 'utf8')

    const tamperedRes = await svc.verifyEncryptedKit(tamperedPath, passphrase)
    expect(tamperedRes.valid).toBe(false)
  })
})
