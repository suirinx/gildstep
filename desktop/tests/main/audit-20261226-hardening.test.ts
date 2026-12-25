import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import {
  formatLocalCalendarDate,
  resolveDefaultReconciliationLockDate
} from '../../src/shared/engine/reconciliation'
import {
  RedactedWebhookError,
  sanitizeWebhookPayload
} from '../../src/main/services/agent/redactedWebhookService'
import {
  OcrService,
  isValidTesseractLang,
  prepareTesseractImagePath
} from '../../src/main/services/ocr/ocrService'
import {
  computeOpaqueVaultId,
  createGildstepSyncEngine,
  createPolicyScopedFetch,
  resolveTrustedTailscaleExecutable,
  type PrunableSyncTransport
} from '../../src/main/services/sync'
import { signAwsSigV4Request } from '../../src/main/services/sync/awsSigV4'
import { S3CompatibleTransport } from '../../src/main/services/sync/transports/S3CompatibleTransport'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Audit 2026-12-26 Hardening (N06–N07, S3 basePath, TZ month-start, Tailscale CWD, Webhook canary, Timeouts, OCR)', () => {
  it('N06: S3CompatibleTransport marks listingTruncated=true & fullRescanPerformed=false when hitting page cap or missing continuation token', async () => {
    let seenSignal: AbortSignal | null | undefined
    const makePageXml = (key: string, truncated: boolean, nextToken?: string) => `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <IsTruncated>${truncated ? 'true' : 'false'}</IsTruncated>
  ${nextToken ? `<NextContinuationToken>${nextToken}</NextContinuationToken>` : ''}
  <Contents>
    <Key>${key}</Key>
    <ETag>"etag-1"</ETag>
    <Size>128</Size>
  </Contents>
</ListBucketResult>`

    // Case 1: Page cap reached while IsTruncated=true
    const capVaultId = computeOpaqueVaultId('ledger-trunc-cap', 'gildstep-s3-vault')
    let pageCalls = 0
    const transportCap = new S3CompatibleTransport({
      endpointUrl: 'https://r2.example.cloudflarestorage.com',
      region: 'auto',
      bucket: 'my-vault',
      prefix: 'backups',
      addressingStyle: 'path',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'super-secret',
      ledgerId: 'ledger-trunc-cap',
      maxListPages: 2,
      fetchFn: async (_url, init) => {
        seenSignal = init?.signal
        pageCalls += 1
        return new Response(
          makePageXml(`backups/${capVaultId}/operations/batch-${pageCalls}.bin`, true, `tok-${pageCalls + 1}`),
          { status: 200 }
        )
      }
    })
    const resCap = await transportCap.discoverChanges({ remoteChangeToken: null, knownVersionVector: {} })
    expect(seenSignal).toBeInstanceOf(AbortSignal)
    expect(pageCalls).toBe(2)
    expect(resCap.fullRescanPerformed).toBe(false)
    expect(resCap.listingTruncated).toBe(true)
    expect(resCap.nextChangeToken).toBeNull()

    // Case 2: Server returns IsTruncated=true without NextContinuationToken
    const missingVaultId = computeOpaqueVaultId('ledger-trunc-missing', 'gildstep-s3-vault')
    const transportBrokenToken = new S3CompatibleTransport({
      endpointUrl: 'https://r2.example.cloudflarestorage.com',
      region: 'auto',
      bucket: 'my-vault',
      prefix: 'backups',
      addressingStyle: 'path',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'super-secret',
      ledgerId: 'ledger-trunc-missing',
      fetchFn: async () =>
        new Response(makePageXml(`backups/${missingVaultId}/operations/batch-1.bin`, true), { status: 200 })
    })
    const resBroken = await transportBrokenToken.discoverChanges({
      remoteChangeToken: null,
      knownVersionVector: {}
    })
    expect(resBroken.fullRescanPerformed).toBe(false)
    expect(resBroken.listingTruncated).toBe(true)
    expect(resBroken.nextChangeToken).toBeNull()

    // Case 3 (P1-08): HTTP 200 empty body, malformed XML, or missing <IsTruncated> MUST fail closed!
    for (const badXml of [
      '',
      '<ListBucketResult><Contents><Key>partial</Key>',
      `<ListBucketResult><Contents><Key>backups/${missingVaultId}/operations/b1.bin</Key></Contents></ListBucketResult>`
    ]) {
      const transportBadXml = new S3CompatibleTransport({
        endpointUrl: 'https://r2.example.cloudflarestorage.com',
        region: 'auto',
        bucket: 'my-vault',
        prefix: 'backups',
        addressingStyle: 'path',
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'super-secret',
        ledgerId: 'ledger-trunc-missing',
        fetchFn: async () => new Response(badXml, { status: 200 })
      })
      const resBad = await transportBadXml.discoverChanges({
        remoteChangeToken: null,
        knownVersionVector: {}
      })
      expect(resBad.fullRescanPerformed).toBe(false)
      expect(resBad.listingTruncated).toBe(true)
      expect(resBad.nextChangeToken).toBeNull()
    }
  })

  it('N07: SyncCoordinator fails closed and FORBIDS pruning or claiming full sync success when listing is truncated', async () => {
    const engine = new SqliteEngine(':memory:')
    initializeFreshDatabase(engine, { profile: 'real' })
    try {
      const peer = createGildstepSyncEngine({ engine })
      let deleteCalled = false
      const truncatedTransport: PrunableSyncTransport = {
        id: 's3_compatible',
        policy: 'S3CompatiblePolicy',
        capabilities: {
          supportsIncrementalChangeFeed: false,
          supportsResumableUpload: false,
          supportsDirectBidirectionalHttp: false,
          supportsConditionalWrite: false,
          maxBatchBytes: 256 * 1024
        },
        deliveryScope: 's3:truncated-test-scope',
        connect: async () => undefined,
        disconnect: async () => undefined,
        discoverChanges: async () => ({
          refs: [{ kind: 'op_batch', objectId: 'operations/batch-1.bin' }],
          nextChangeToken: null,
          fullRescanPerformed: false,
          listingTruncated: true
        }),
        upload: async () => [],
        download: async () => [],
        publishProgress: async () => undefined,
        deleteObjects: async () => {
          deleteCalled = true
        }
      }
      peer.coordinator.registerTransport(truncatedTransport)

      await expect(peer.coordinator.syncNow()).rejects.toThrow(/truncated/i)
      expect(deleteCalled).toBe(false)
      const status = peer.coordinator.getStatus()
      const dest = status.destinations.find((d) => d.transportId === 's3_compatible')
      expect(dest?.lastSyncedAt ?? null).toBeNull()
      expect(dest?.status).toBe('error')
      expect(dest?.lastError).toBeTruthy()
    } finally {
      engine.close()
    }
  })

  it('S3 SigV4 & S3CompatibleTransport preserve reverse-proxy endpoint basePath prefix matching Android', async () => {
    const signedPath = signAwsSigV4Request({
      addressingStyle: 'path',
      method: 'GET',
      endpointUrl: 'https://nas.example.com/s3/proxy/',
      bucket: 'my-vault',
      objectKey: 'prefix/operations/batch.bin',
      region: 'auto',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'secret-key',
      amzDate: '20261226T000000Z'
    })
    expect(signedPath.canonicalUri).toBe('/s3/proxy/my-vault/prefix/operations/batch.bin')
    expect(signedPath.requestUrl).toBe('https://nas.example.com/s3/proxy/my-vault/prefix/operations/batch.bin')

    const signedVhost = signAwsSigV4Request({
      addressingStyle: 'virtual_host',
      method: 'PUT',
      endpointUrl: 'https://nas.example.com/s3',
      bucket: 'my-vault',
      objectKey: 'prefix/operations/batch.bin',
      region: 'auto',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'secret-key',
      amzDate: '20261226T000000Z'
    })
    expect(signedVhost.canonicalUri).toBe('/s3/prefix/operations/batch.bin')
    expect(signedVhost.requestUrl).toBe('https://my-vault.nas.example.com/s3/prefix/operations/batch.bin')

    const requestedUrls: string[] = []
    const transport = new S3CompatibleTransport({
      endpointUrl: 'https://nas.example.com/s3/proxy/',
      region: 'auto',
      bucket: 'my-vault',
      prefix: 'backups',
      addressingStyle: 'path',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'secret-key',
      ledgerId: 'ledger-proxy',
      fetchFn: async (url) => {
        requestedUrls.push(url)
        return new Response(
          '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>',
          { status: 200 }
        )
      }
    })
    await transport.connect()
    expect(requestedUrls[0]).toMatch(/^https:\/\/nas\.example\.com\/s3\/proxy\/my-vault\?/)

    // P2: Percent-encoded & non-ASCII basePath segments are single-encoded consistently with Android
    const signedEncoded = signAwsSigV4Request({
      addressingStyle: 'path',
      method: 'GET',
      endpointUrl: 'https://nas.example.com/s3/my%20proxy/%E6%B5%8B%E8%AF%95',
      bucket: 'my-vault',
      objectKey: 'op/b1.bin',
      region: 'auto',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'secret-key',
      amzDate: '20261226T000000Z'
    })
    expect(signedEncoded.canonicalUri).toBe('/s3/my%20proxy/%E6%B5%8B%E8%AF%95/my-vault/op/b1.bin')
  })

  it('Reconciliation default lock date respects local calendar date at UTC+8 Jan 1 00:30 (not UTC previous day)', () => {
    // 2026-01-01 00:30:00 UTC+8 === 2025-12-31T16:30:00.000Z (still Dec 31 in UTC!)
    const jan1UtcPlus8 = new Date('2025-12-31T16:30:00.000Z')
    expect(formatLocalCalendarDate(jan1UtcPlus8, 'Asia/Shanghai')).toBe('2026-01-01')
    expect(resolveDefaultReconciliationLockDate(jan1UtcPlus8, 'Asia/Shanghai')).toBe('2025-12-31')

    // 2026-03-01 00:15:00 UTC+8 === 2026-02-28T16:15:00.000Z
    const mar1UtcPlus8 = new Date('2026-02-28T16:15:00.000Z')
    expect(resolveDefaultReconciliationLockDate(mar1UtcPlus8, 'Asia/Shanghai')).toBe('2026-02-28')

    // Leap year: 2024-03-01 00:10:00 UTC+8 -> 2024-02-29
    const leapMar1 = new Date('2024-02-29T16:10:00.000Z')
    expect(resolveDefaultReconciliationLockDate(leapMar1, 'Asia/Shanghai')).toBe('2024-02-29')
  })

  it('TailscaleProbe resolves absolute trusted PATH / ProgramFiles executables and rejects relative/CWD entries on Windows', () => {
    const existing = new Set([
      '.\\tailscale.exe',
      'relative\\bin\\tailscale.exe',
      'C:\\Program Files\\Tailscale\\tailscale.exe',
      'C:\\Tools\\tailscale.cmd'
    ])
    const resolved = resolveTrustedTailscaleExecutable(
      {
        PATH: '.;..;relative\\bin;C:\\Tools',
        ProgramFiles: 'C:\\Program Files'
      },
      'win32',
      (p) => existing.has(p)
    )
    expect(resolved).toBe('C:\\Program Files\\Tailscale\\tailscale.exe')

    // When only relative PATH has tailscale.exe and ProgramFiles is absent -> returns null (never executes CWD binary!)
    const blockedCwd = resolveTrustedTailscaleExecutable(
      { PATH: '.;relative\\bin' },
      'win32',
      (p) => p === '.\\tailscale.exe' || p === 'relative\\bin\\tailscale.exe'
    )
    expect(blockedCwd).toBeNull()
  })

  it('RedactedWebhookService blocks bare privacy canary (8362517 / 8,362,517) and unredacted raw numeric amounts', () => {
    for (const badConclusion of [
      'Brief check 8362517 ok',
      'Brief check 8,362,517 ok',
      'Value 83,625.17 leaked',
      '总资产 1285000 保持稳定',
      'Portfolio net worth 500000 stable',
      'Account balance: 42000 ready',
      'Position value 1,250,000 noted',
      'Account 98765432 active'
    ]) {
      expect(() =>
        sanitizeWebhookPayload({
          title: 'Daily Research',
          conclusion: badConclusion
        })
      ).toThrow(RedactedWebhookError)
    }

    // P1-09: Signed currency amounts (e.g. "USD -42000.00", "+$5000", "¥-1,200") MUST be scrubbed (never sent plaintext)
    const signedClean = sanitizeWebhookPayload({
      title: 'Signed PnL Test',
      asOfDate: '2026-12-26',
      tickers: ['AAPL'],
      marketTags: ['US'],
      signalDirection: 'watch',
      confidence: 'medium',
      conclusion: 'Delta USD -42000.00 and +$5000 and ¥-1,200 and -5000 元 scrubbed cleanly.'
    })
    const signedSerialized = JSON.stringify(signedClean)
    expect(signedSerialized).not.toContain('42000')
    expect(signedSerialized).not.toContain('5000')
    expect(signedSerialized).not.toContain('1,200')
    expect(signedSerialized).not.toContain('USD')

    // Legitimate brief with 6-digit A-share ticker, 4-digit HK ticker, date, and ratios still succeeds
    const clean = sanitizeWebhookPayload({
      title: 'Weekly Review',
      asOfDate: '2026-12-26',
      tickers: ['AAPL', '600519', '0700.HK'],
      marketTags: ['US', 'CN_A'],
      signalDirection: 'watch',
      confidence: 'high',
      conclusion: '600519 PE 18.5 with +4.2% weekly move across 3 core positions.'
    })
    expect(clean.tickers).toEqual(['AAPL', '600519', '0700.HK'])
    expect(clean.asOfDate).toBe('2026-12-26')
  })

  it('NetworkPolicies.createPolicyScopedFetch attaches an explicit AbortSignal timeout by default', async () => {
    let seenSignal: AbortSignal | null | undefined
    const scoped = createPolicyScopedFetch(
      'S3CompatiblePolicy',
      async (_url, init) => {
        seenSignal = init?.signal
        return new Response('ok', { status: 200 })
      },
      { defaultTimeoutMs: 5000 }
    )
    await scoped('https://r2.example.cloudflarestorage.com/bucket')
    expect(seenSignal).toBeInstanceOf(AbortSignal)
  })

  it('OcrService enforces strict tesseractLang allowlist and stages ASCII temp paths for CJK Windows paths', () => {
    expect(isValidTesseractLang('chi_sim+eng')).toBe(true)
    expect(isValidTesseractLang('zh-hans')).toBe(true)
    expect(isValidTesseractLang('--psm')).toBe(false)
    expect(isValidTesseractLang('-c tessedit=1')).toBe(false)
    expect(isValidTesseractLang('eng;rm -rf')).toBe(false)
    expect(isValidTesseractLang('../evil')).toBe(false)

    // Tampered config on disk falls back to safe default language
    const secDir = makeTempDir('gs-ocr-sec-')
    fs.writeFileSync(
      path.join(secDir, 'ocr-config.json'),
      JSON.stringify({ engineMode: 'local_tesseract', tesseractLang: '--psm 6' }),
      'utf8'
    )
    const ocr = new OcrService({ securityDir: secDir })
    expect(ocr.getSettings().tesseractLang).toBe('chi_sim+eng')

    // CJK Windows path stages inside private pure-ASCII subdir and cleans it up cleanly
    const tmpDir = makeTempDir('gs-ocr-stage-')
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const staged = prepareTesseractImagePath(
      'D:\\测试目录\\交易截图.png',
      fakePng,
      '.png',
      'win32',
      tmpDir,
      path.join(tmpDir, 'private-sec')
    )
    expect(staged.stdinBuffer).toBeUndefined()
    expect(staged.targetPath).not.toContain('测试')
    expect(/^[\x20-\x7E]+$/.test(staged.targetPath)).toBe(true)
    expect(staged.targetPath.startsWith(path.join(tmpDir, 'private-sec'))).toBe(true)
    expect(fs.existsSync(staged.targetPath)).toBe(true)
    staged.cleanup()
    expect(fs.existsSync(staged.targetPath)).toBe(false)

    // P1-10: When BOTH source path AND temp/private dirs contain non-ASCII, stream via stdin (NEVER drive root!)
    const stdinFallback = prepareTesseractImagePath(
      'D:\\测试目录\\交易截图.png',
      fakePng,
      '.png',
      'win32',
      'C:\\Users\\张三\\AppData\\Local\\Temp',
      'C:\\Users\\张三\\.gildstep\\security'
    )
    expect(stdinFallback.targetPath).toBe('stdin')
    expect(stdinFallback.stdinBuffer).toEqual(fakePng)
    stdinFallback.cleanup()
  })
})
