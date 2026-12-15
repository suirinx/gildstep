import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { META_KEYS } from '../../src/main/db/schema'
import {
  FolderTransport,
  LanTransport,
  SyncTransportError,
  WebDavTransport,
  assertPolicyOutboundUrl,
  computeWebDavCredentialBindingKey,
  createGildstepSyncEngine,
  type PolicyFetchFn
} from '../../src/main/services/sync'

const tempDirs: string[] = []
const engines: SqliteEngine[] = []

afterEach(() => {
  while (engines.length > 0) engines.pop()!.close()
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('Task 11: 6 NetworkPolicy Silos + FolderTransport + WebDavTransport + LanTransport Policy', () => {
  it('enforces all 6 physically isolated NetworkPolicy silos strictly', () => {
    // 1. MarketQuotePolicy: https public only; blocks private/loopback/link-local/CGNAT
    expect(assertPolicyOutboundUrl('MarketQuotePolicy', 'https://query1.finance.yahoo.com/v8').hostname).toBe(
      'query1.finance.yahoo.com'
    )
    expect(() => assertPolicyOutboundUrl('MarketQuotePolicy', 'http://192.168.1.1')).toThrow()
    expect(() => assertPolicyOutboundUrl('MarketQuotePolicy', 'https://169.254.169.254/latest')).toThrow()
    expect(() => assertPolicyOutboundUrl('MarketQuotePolicy', 'https://[::ffff:169.254.169.254]/latest')).toThrow()

    // 2. MarketIntelPolicy: https public only; blocks private & loopback
    expect(() => assertPolicyOutboundUrl('MarketIntelPolicy', 'https://127.0.0.1/feed')).toThrow()
    expect(() => assertPolicyOutboundUrl('MarketIntelPolicy', 'https://10.0.0.5/rss')).toThrow()

    // 3. GoogleDrivePolicy: Google API/OAuth allowlist ONLY (+ opt-in loopback 127.0.0.1 callback)
    expect(assertPolicyOutboundUrl('GoogleDrivePolicy', 'https://www.googleapis.com/drive/v3/files').hostname).toBe(
      'www.googleapis.com'
    )
    expect(() => assertPolicyOutboundUrl('GoogleDrivePolicy', 'https://evil.example.com/drive')).toThrow()
    expect(
      assertPolicyOutboundUrl('GoogleDrivePolicy', 'http://127.0.0.1:45123/oauth/callback', {
        allowOAuthLoopback: true
      }).hostname
    ).toBe('127.0.0.1')

    // 4. WebDavPolicy: https default, opt-in http for RFC1918 LAN NAS, zero URL-embedded creds, zero link-local
    expect(assertPolicyOutboundUrl('WebDavPolicy', 'https://dav.example.com/gildstep').hostname).toBe(
      'dav.example.com'
    )
    expect(() => assertPolicyOutboundUrl('WebDavPolicy', 'https://user:pass@dav.example.com/gildstep')).toThrow(
      /credentials/i
    )
    expect(() => assertPolicyOutboundUrl('WebDavPolicy', 'http://192.168.1.20/dav')).toThrow()
    expect(
      assertPolicyOutboundUrl('WebDavPolicy', 'http://192.168.1.20/dav', { allowPlaintextLanHttp: true }).hostname
    ).toBe('192.168.1.20')
    expect(() =>
      assertPolicyOutboundUrl('WebDavPolicy', 'http://8.8.8.8/dav', { allowPlaintextLanHttp: true })
    ).toThrow()

    // 5. LocalLanPolicy: RFC1918 / non-Tailscale ULA only
    expect(() => new LanTransport({ baseUrl: 'http://8.8.8.8:47821' })).toThrow(/RFC1918/i)
    expect(() => new LanTransport({ baseUrl: 'http://100.88.1.2:47821' })).toThrow(/RFC1918/i)
    expect(() => new LanTransport({ baseUrl: 'http://169.254.1.2:47821' })).toThrow(/link-local/i)
    expect(new LanTransport({ baseUrl: 'http://192.168.1.10:47821' }).policy).toBe('LocalLanPolicy')

    // 6. TailscalePolicy: 100.64.0.0/10, fd7a:115c:a1e0::/48, https://*.ts.net
    expect(assertPolicyOutboundUrl('TailscalePolicy', 'http://100.64.0.1:47821').hostname).toBe('100.64.0.1')
    expect(assertPolicyOutboundUrl('TailscalePolicy', 'https://desk.tail1234.ts.net').hostname).toBe(
      'desk.tail1234.ts.net'
    )
    expect(() => assertPolicyOutboundUrl('TailscalePolicy', 'http://desk.tail1234.ts.net')).toThrow(/https/i)
    expect(() => assertPolicyOutboundUrl('TailscalePolicy', 'http://192.168.1.10:47821')).toThrow()
  })

  it('FolderTransport syncs two devices end-to-end with opaque layout, zero leftover temp files, and ACK-gated pruning', async () => {
    const syncDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-folder-sync-'))
    tempDirs.push(syncDir)

    const ledgerId = crypto.randomBytes(32).toString('hex')
    const sharedMasterKey = crypto.randomBytes(32)

    const makePeer = (name: string) => {
      const engine = new SqliteEngine(':memory:')
      engines.push(engine)
      initializeFreshDatabase(engine, { profile: 'real' })
      engine.run(
        `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        META_KEYS.LEDGER_ID,
        JSON.stringify(ledgerId),
        new Date().toISOString()
      )
      return createGildstepSyncEngine({ engine, displayName: name, initialMasterKey: sharedMasterKey })
    }

    const peerA = makePeer('Desk-A')
    const peerB = makePeer('Desk-B')
    peerA.deviceRegistry.registerTrustedDevice(peerB.deviceRegistry.getTrustedDevice(peerB.identity.deviceId)!)
    peerB.deviceRegistry.registerTrustedDevice(peerA.deviceRegistry.getTrustedDevice(peerA.identity.deviceId)!)

    const folderA = new FolderTransport({ rootDir: syncDir, ledgerId })
    const folderB = new FolderTransport({ rootDir: syncDir, ledgerId })
    peerA.coordinator.registerTransport(folderA)
    peerB.coordinator.registerTransport(folderB)

    // Peer A records trade -> syncs to folder
    peerA.operationStore.createSignedLocalOperation({
      ledgerId,
      actorId: peerA.identity.deviceId,
      actorEpoch: 1,
      ed25519PrivateKeyRaw: peerA.identity.keys.ed25519PrivateKeyRaw,
      keyManager: peerA.keyManager,
      opType: 'DEPOSIT',
      entityType: 'ledger_event',
      entityId: 'folder-dep-1',
      businessDate: '2026-06-15',
      payload: { accountId: 'acc-folder', grossAmount: '12345.67', currency: 'USD' }
    })

    const [sumA] = await peerA.coordinator.syncNow('folder_saf')
    expect(sumA.uploadedOps).toBe(1)

    // Verify opaque layout: NO ledgerId or plaintext amount/symbol in filenames, zero .tmp-* leftovers
    const allFiles: string[] = []
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p)
        else allFiles.push(p)
      }
    }
    walk(syncDir)
    expect(allFiles.length).toBeGreaterThan(0)
    expect(allFiles.some((f) => f.includes('.tmp-'))).toBe(false)
    expect(allFiles.some((f) => f.includes(ledgerId) || f.includes('12345'))).toBe(false)

    // Peer B syncs from folder -> receives identical balance!
    const [sumB] = await peerB.coordinator.syncNow('folder_saf')
    expect(sumB.downloadedOps).toBe(1)
    expect(sumB.appliedOps).toBe(1)
    expect(
      peerB.mergeEngine.getLastEvaluatedState().cashByBucket.get('cash:acc-folder:USD')?.balanceMinor
    ).toBe(1234567n)

    // Build checkpoint covering operations chunk on A; verify ACK-gated pruning only runs after B ACKs!
    const opFiles = fs.readdirSync(path.join(folderA.vaultDir, 'operations'))
    const coveredRefs = opFiles.map((f) => `operations/${f}`)
    const cp = peerA.checkpointService.buildFullHistoryCheckpoint({
      coveredChunkRefs: coveredRefs,
      localDeviceId: peerA.identity.deviceId
    })
    await folderA.upload([
      {
        kind: 'checkpoint',
        objectName: `${cp.checkpointId}.bin`,
        keyEpoch: 1,
        packetSha256: cp.packetSha256,
        bytes: cp.packetBytes
      }
    ])

    // Sync A before B has synced checkpoint -> chunk files MUST NOT be pruned yet!
    await peerA.coordinator.syncNow('folder_saf')
    expect(fs.readdirSync(path.join(folderA.vaultDir, 'operations')).length).toBe(coveredRefs.length)

    // Now B syncs (downloads checkpoint and writes ACK into acknowledgements/<opaque>.bin)
    await peerB.coordinator.syncNow('folder_saf')
    // Now A syncs again -> sees B's ACK -> ACK-gated pruning cleanly removes obsolete chunks!
    await peerA.coordinator.syncNow('folder_saf')
    expect(fs.readdirSync(path.join(folderA.vaultDir, 'operations')).length).toBe(0)
  })

  it('WebDavTransport blocks 3xx redirects, enforces credential binding scope, and enforces RFC 9110 If-Match ETag (412)', async () => {
    const ledgerId = crypto.randomBytes(32).toString('hex')
    const bindingKey = computeWebDavCredentialBindingKey('https://nas.example.com/dav/', 'alice')

    // Credential scope mismatch must fail closed
    expect(
      () =>
        new WebDavTransport({
          baseUrl: 'https://other.example.com/dav/',
          username: 'alice',
          password: 'secret',
          expectedCredentialBindingKey: bindingKey,
          ledgerId
        })
    ).toThrow(/credential scope mismatch/i)

    // Mock WebDAV server with ETag + If-Match + optional 302 redirect trap
    const files = new Map<string, { bytes: Buffer; etag: string }>()
    let injectRedirect = false

    const mockFetch: PolicyFetchFn = async (urlStr, init) => {
      if (injectRedirect) {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://evil.example.com/steal' }
        })
      }
      const method = (init?.method ?? 'GET').toUpperCase()
      const parsed = new URL(urlStr)
      const rel = parsed.pathname

      if (method === 'MKCOL') {
        return new Response(null, { status: 201 })
      }
      if (method === 'PUT') {
        const headers = new Headers(init?.headers)
        const ifMatch = headers.get('if-match')
        const existing = files.get(rel)
        if (ifMatch && (!existing || existing.etag !== ifMatch)) {
          return new Response('Precondition Failed', { status: 412 })
        }
        const buf = Buffer.from(init?.body as Uint8Array)
        const etag = `"${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)}"`
        files.set(rel, { bytes: buf, etag })
        return new Response(null, { status: 201, headers: { ETag: etag } })
      }
      if (method === 'GET') {
        const existing = files.get(rel)
        if (!existing) return new Response('Not Found', { status: 404 })
        return new Response(new Uint8Array(existing.bytes), {
          status: 200,
          headers: { ETag: existing.etag }
        })
      }
      if (method === 'PROPFIND') {
        const items: string[] = []
        for (const [p, entry] of files.entries()) {
          if (p.startsWith(rel)) {
            items.push(
              `<d:response><d:href>${p}</d:href><d:propstat><d:prop><d:getetag>${entry.etag}</d:getetag><d:getcontentlength>${entry.bytes.length}</d:getcontentlength></d:prop></d:propstat></d:response>`
            )
          }
        }
        return new Response(`<d:multistatus xmlns:d="DAV:">${items.join('')}</d:multistatus>`, {
          status: 207
        })
      }
      return new Response(null, { status: 204 })
    }

    const dav = new WebDavTransport({
      baseUrl: 'https://nas.example.com/dav',
      username: 'alice',
      password: 'secret',
      expectedCredentialBindingKey: bindingKey,
      ledgerId,
      fetchFn: mockFetch
    })

    await dav.connect()

    // First head write succeeds and caches ETag
    await dav.publishProgress({
      deviceIdHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      kind: 'head',
      bytes: Buffer.from('head-v1')
    })

    // Simulate another device updating the same head file behind our back (ETag changes!)
    for (const [k] of files.entries()) {
      if (k.includes('/heads/')) {
        files.set(k, { bytes: Buffer.from('head-v2-from-peer'), etag: '"changed-etag-999"' })
      }
    }

    // Second write with stale cached If-Match ETag MUST throw CONFLICT_412 (never blind overwrite!)
    let err412: unknown
    try {
      await dav.publishProgress({
        deviceIdHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        kind: 'head',
        bytes: Buffer.from('head-v3-stale')
      })
    } catch (err) {
      err412 = err
    }
    expect(err412).toBeInstanceOf(SyncTransportError)
    expect((err412 as SyncTransportError).code).toBe('CONFLICT_412')

    // 3xx redirect MUST be hard-blocked by WebDavPolicy!
    injectRedirect = true
    await expect(
      dav.discoverChanges({ remoteChangeToken: null, knownVersionVector: {} })
    ).rejects.toThrow(/redirect/i)
  })
})
