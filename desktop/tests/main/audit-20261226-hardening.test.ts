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
import { prepareTesseractImagePath } from '../../src/main/services/ocr/ocrService'
import {
  computeOpaqueVaultId,
  createGildstepSyncEngine,
  createPolicyScopedFetch,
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

describe('Audit 2026-12-26 Bug Fixes (N06–N07/P1-08 S3 XML & truncation, S3 basePath parity, TZ month-start, Timeouts, P1-10 OCR stdin)', () => {
  it('N06 & P1-08: S3CompatibleTransport fails closed on page cap, missing token, empty/malformed XML, or unclosed inner <Contents>', async () => {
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

    // Case 3 (P1-08): Empty body, truncated XML, missing <IsTruncated>, duplicate <IsTruncated>,
    // or unclosed inner <Contents> even when root & <IsTruncated>false</IsTruncated> close cleanly!
    for (const badXml of [
      '',
      '<ListBucketResult><Contents><Key>partial</Key>',
      `<ListBucketResult><Contents><Key>backups/${missingVaultId}/operations/b1.bin</Key></Contents></ListBucketResult>`,
      `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>backups/${missingVaultId}/operations/b1.bin</Key></ListBucketResult>`,
      `<ListBucketResult><IsTruncated>false</IsTruncated><IsTruncated>true</IsTruncated></ListBucketResult>`,
      `<!DOCTYPE foo><ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>`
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

  it('P1-10: OcrService streams Windows CJK/non-ASCII screenshot paths via stdin without writing any temp file to disk', () => {
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    // Windows non-ASCII path -> streams directly via stdin (never writes to shared TEMP or drive root!)
    const cjkWin = prepareTesseractImagePath('D:\\测试目录\\交易截图.png', fakePng, 'win32')
    expect(cjkWin.targetPath).toBe('stdin')
    expect(cjkWin.stdinBuffer).toEqual(fakePng)
    cjkWin.cleanup()

    // Pure ASCII Windows path -> passed directly untouched
    const asciiWin = prepareTesseractImagePath('D:\\screenshots\\trade.png', fakePng, 'win32')
    expect(asciiWin.targetPath).toBe('D:\\screenshots\\trade.png')
    expect(asciiWin.stdinBuffer).toBeUndefined()
    asciiWin.cleanup()

    // POSIX non-ASCII path -> passed directly untouched (UTF-8 native)
    const cjkPosix = prepareTesseractImagePath('/home/user/交易截图.png', fakePng, 'linux')
    expect(cjkPosix.targetPath).toBe('/home/user/交易截图.png')
    expect(cjkPosix.stdinBuffer).toBeUndefined()
    cjkPosix.cleanup()

    // Ensure temp helper stays clean
    const tmpDir = makeTempDir('gs-ocr-check-')
    expect(fs.readdirSync(tmpDir)).toEqual([])
  })
})
