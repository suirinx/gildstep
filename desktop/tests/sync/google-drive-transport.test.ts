import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import {
  GDRIVE_SCOPE_APPDATA,
  GDRIVE_SCOPE_FILE,
  GoogleDriveOAuth,
  GoogleDriveTransport,
  createGildstepSyncEngine,
  createInMemorySecretSlotStore,
  encodeGsbackupArchive,
  generatePkceChallenge,
  migrateGoogleDriveByoProject,
  sha256HexBytes,
  type PolicyFetchFn
} from '../../src/main/services/sync'

const tempDirs: string[] = []
const engines: SqliteEngine[] = []

afterEach(() => {
  while (engines.length > 0) engines.pop()!.close()
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

interface MockDriveFile {
  id: string
  name: string
  mimeType: string
  parents: string[]
  bytes: Buffer
  trashed: boolean
}

function createMockGoogleDriveApi() {
  const files = new Map<string, MockDriveFile>()
  const resumableSessions = new Map<string, { meta: Record<string, unknown>; chunks: Buffer[]; totalLen: number }>()
  let idCounter = 1
  let changeCounter = 100
  const changeLog: Array<{ token: number; fileId: string }> = []
  let expiredTokenBefore = 0
  let forcedNextError: { status: number; body: Record<string, unknown> } | null = null
  let dropNextMultipartAfterCommit = false
  let tokenExchangeRequests: URLSearchParams[] = []

  const fetchFn: PolicyFetchFn = async (urlStr, init) => {
    const url = new URL(urlStr)
    const method = (init?.method ?? 'GET').toUpperCase()

    // OAuth token endpoint
    if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/token') {
      const form = new URLSearchParams(String(init?.body ?? ''))
      tokenExchangeRequests.push(form)
      if (!form.get('client_id') || !form.get('client_secret')) {
        return new Response(JSON.stringify({ error: 'invalid_client' }), { status: 401 })
      }
      return new Response(
        JSON.stringify({
          access_token: `access-tok-${tokenExchangeRequests.length}`,
          refresh_token: form.get('refresh_token') ?? 'refresh-tok-1',
          expires_in: 3600,
          scope: `${GDRIVE_SCOPE_APPDATA}`
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    if (forcedNextError) {
      const err = forcedNextError
      forcedNextError = null
      return new Response(JSON.stringify(err.body), {
        status: err.status,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Resumable upload chunk PUT
    if (url.pathname.startsWith('/upload/drive/v3/resumable/')) {
      const sessId = url.pathname.split('/').pop()!
      const sess = resumableSessions.get(sessId)
      if (!sess) return new Response('Session not found', { status: 404 })
      const headers = new Headers(init?.headers)
      const range = headers.get('content-range') ?? ''
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range)
      const chunk = Buffer.from(init?.body as Uint8Array)
      sess.chunks.push(chunk)
      const endByte = m ? Number.parseInt(m[2], 10) : sess.totalLen - 1
      const total = m ? Number.parseInt(m[3], 10) : sess.totalLen
      if (endByte + 1 < total) {
        return new Response(null, {
          status: 308,
          headers: { Range: `bytes=0-${endByte}` }
        })
      }
      const id = String(sess.meta.id ?? `drv_${idCounter++}`)
      const file: MockDriveFile = {
        id,
        name: String(sess.meta.name),
        mimeType: 'application/octet-stream',
        parents: Array.isArray(sess.meta.parents) ? sess.meta.parents.map(String) : [],
        bytes: Buffer.concat(sess.chunks),
        trashed: false
      }
      files.set(id, file)
      changeLog.push({ token: ++changeCounter, fileId: id })
      return new Response(JSON.stringify({ id: file.id, name: file.name }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Generate IDs
    if (url.pathname === '/drive/v3/files/generateIds') {
      const count = Number.parseInt(url.searchParams.get('count') ?? '1', 10)
      const ids = Array.from({ length: count }, () => `gen_id_${idCounter++}`)
      return new Response(JSON.stringify({ ids }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Start page token
    if (url.pathname === '/drive/v3/changes/startPageToken') {
      return new Response(JSON.stringify({ startPageToken: String(changeCounter) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Changes list
    if (url.pathname === '/drive/v3/changes') {
      const tokenNum = Number.parseInt(url.searchParams.get('pageToken') ?? '0', 10)
      if (tokenNum < expiredTokenBefore) {
        return new Response(JSON.stringify({ error: { message: 'Page token expired' } }), {
          status: 410
        })
      }
      const changes = changeLog
        .filter((c) => c.token > tokenNum)
        .map((c) => {
          const f = files.get(c.fileId)
          return {
            fileId: c.fileId,
            removed: !f || f.trashed,
            file: f
              ? { id: f.id, name: f.name, parents: f.parents, size: String(f.bytes.length), trashed: f.trashed }
              : undefined
          }
        })
      return new Response(
        JSON.stringify({ changes, newStartPageToken: String(changeCounter) }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    // Upload files (multipart or resumable init)
    if (url.pathname === '/upload/drive/v3/files' && method === 'POST') {
      const uploadType = url.searchParams.get('uploadType')
      if (uploadType === 'resumable') {
        const meta = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        const sessId = crypto.randomBytes(8).toString('hex')
        const totalLen = Number.parseInt(
          new Headers(init?.headers).get('x-upload-content-length') ?? '0',
          10
        )
        resumableSessions.set(sessId, { meta, chunks: [], totalLen })
        return new Response(null, {
          status: 200,
          headers: {
            Location: `https://www.googleapis.com/upload/drive/v3/resumable/${sessId}`
          }
        })
      }

      // Multipart parse
      const rawBuf = Buffer.from(init?.body as Uint8Array)
      const contentType = new Headers(init?.headers).get('content-type') ?? ''
      const boundary = /boundary=([^\s;]+)/.exec(contentType)?.[1] ?? ''
      const delim = Buffer.from(`--${boundary}`)
      const firstPartStart = rawBuf.indexOf(delim) + delim.length
      const secondPartStart = rawBuf.indexOf(delim, firstPartStart)
      const part1 = rawBuf.subarray(firstPartStart, secondPartStart).toString('utf8')
      const jsonStr = part1.split('\r\n\r\n').slice(1).join('\r\n\r\n').trim()
      const meta = JSON.parse(jsonStr) as Record<string, unknown>

      const endBoundary = rawBuf.indexOf(Buffer.from(`\r\n--${boundary}--`), secondPartStart)
      const part2HeaderEnd = rawBuf.indexOf(Buffer.from('\r\n\r\n'), secondPartStart) + 4
      const binBytes = Buffer.from(rawBuf.subarray(part2HeaderEnd, endBoundary))

      const id = String(meta.id ?? `drv_${idCounter++}`)
      if (files.has(id)) {
        return new Response(JSON.stringify({ error: { message: 'File ID already exists' } }), {
          status: 409
        })
      }
      const file: MockDriveFile = {
        id,
        name: String(meta.name),
        mimeType: String(meta.mimeType ?? 'application/octet-stream'),
        parents: Array.isArray(meta.parents) ? meta.parents.map(String) : [],
        bytes: binBytes,
        trashed: false
      }
      files.set(id, file)
      changeLog.push({ token: ++changeCounter, fileId: id })

      if (dropNextMultipartAfterCommit) {
        dropNextMultipartAfterCommit = false
        return new Response('Simulated mid-upload disconnect', { status: 503 })
      }

      return new Response(JSON.stringify({ id: file.id, name: file.name }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // PATCH media update
    if (url.pathname.startsWith('/upload/drive/v3/files/') && method === 'PATCH') {
      const id = decodeURIComponent(url.pathname.split('/').pop()!)
      const existing = files.get(id)
      if (!existing) return new Response('Not Found', { status: 404 })
      existing.bytes = Buffer.from(init?.body as Uint8Array)
      changeLog.push({ token: ++changeCounter, fileId: id })
      return new Response(JSON.stringify({ id: existing.id, name: existing.name }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Create folder / metadata POST
    if (url.pathname === '/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      const id = `drv_dir_${idCounter++}`
      files.set(id, {
        id,
        name: String(meta.name),
        mimeType: String(meta.mimeType ?? 'application/vnd.google-apps.folder'),
        parents: Array.isArray(meta.parents) ? meta.parents.map(String) : [],
        bytes: Buffer.alloc(0),
        trashed: false
      })
      return new Response(JSON.stringify({ id, name: meta.name }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // List files
    if (url.pathname === '/drive/v3/files' && method === 'GET') {
      const q = url.searchParams.get('q') ?? ''
      const nameMatch = /name = '([^']+)'/.exec(q)
      const parentMatch = /'([^']+)' in parents/.exec(q)
      const mimeMatch = /mimeType = '([^']+)'/.exec(q)

      const matched = [...files.values()].filter((f) => {
        if (f.trashed) return false
        if (nameMatch && f.name !== nameMatch[1]) return false
        if (parentMatch && !f.parents.includes(parentMatch[1])) return false
        if (mimeMatch && f.mimeType !== mimeMatch[1]) return false
        return true
      })
      return new Response(
        JSON.stringify({
          files: matched.map((f) => ({
            id: f.id,
            name: f.name,
            parents: f.parents,
            size: String(f.bytes.length)
          }))
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    // Download or Delete single file
    if (url.pathname.startsWith('/drive/v3/files/')) {
      const id = decodeURIComponent(url.pathname.split('/').pop()!)
      const existing = files.get(id)
      if (method === 'DELETE') {
        if (!existing) return new Response('Not Found', { status: 404 })
        existing.trashed = true
        return new Response(null, { status: 204 })
      }
      if (method === 'GET' && url.searchParams.get('alt') === 'media') {
        if (!existing || existing.trashed) return new Response('Not Found', { status: 404 })
        return new Response(new Uint8Array(existing.bytes), { status: 200 })
      }
    }

    return new Response('Unhandled mock Drive route', { status: 404 })
  }

  return {
    files,
    fetchFn,
    getTokenExchangeRequests: () => tokenExchangeRequests,
    expireTokensBefore: (n: number) => {
      expiredTokenBefore = n
    },
    setForcedNextError: (status: number, body: Record<string, unknown>) => {
      forcedNextError = { status, body }
    },
    setDropNextMultipartAfterCommit: (v: boolean) => {
      dropNextMultipartAfterCommit = v
    }
  }
}

describe('Task 14-Desktop: GoogleDriveOAuth (PKCE + DPAPI BYO + 5-Step Migration) & GoogleDriveTransport', () => {
  it('completes PKCE loopback auth sending BOTH client_id & client_secret, seals BYO credentials (zero plaintext), and handles drive.appdata + drive.file + resumable + generateIds + 410 + 403 matrix', async () => {
    const mockDrive = createMockGoogleDriveApi()
    const secretStore = createInMemorySecretSlotStore()
    const oauth = new GoogleDriveOAuth({
      secretStore,
      fetchFn: mockDrive.fetchFn
    })

    // Save BYO Client ID + Client Secret -> sealed in DPAPI protector (raw slot MUST NOT contain plaintext secret!)
    oauth.saveByoCredentials({
      clientId: 'byo-client-123.apps.googleusercontent.com',
      clientSecret: 'mock-byo-client-secret-value'
    })
    const rawSealed = secretStore.get('gdrive.oauth.byo_credentials.sealed')!
    expect(Buffer.from(rawSealed).toString('utf8')).not.toContain('mock-byo-client-secret-value')

    // PKCE + real ephemeral 127.0.0.1 loopback callback
    const pkce = generatePkceChallenge()
    const listener = await oauth.startLoopbackCallbackListener({
      expectedState: pkce.state,
      timeoutMs: 5000
    })
    expect(listener.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/)

    const authUrl = new URL(
      oauth.buildAuthorizationUrl({ redirectUri: listener.redirectUri, pkce })
    )
    expect(authUrl.searchParams.get('scope')).toBe(GDRIVE_SCOPE_APPDATA)
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256')

    // Simulate browser redirect back to loopback listener
    const waitPromise = listener.waitForCode()
    const cbResp = await fetch(`${listener.redirectUri}?code=mock-auth-code&state=${pkce.state}`)
    expect(cbResp.status).toBe(200)
    const receivedCode = await waitPromise
    expect(receivedCode).toBe('mock-auth-code')

    // Exchange code -> MUST send BOTH client_id AND client_secret + code_verifier!
    const tokens = await oauth.exchangeAuthorizationCode({
      code: receivedCode,
      redirectUri: listener.redirectUri,
      codeVerifier: pkce.codeVerifier
    })
    expect(tokens.accessToken).toBe('access-tok-1')
    const exchangeForm = mockDrive.getTokenExchangeRequests()[0]
    expect(exchangeForm.get('client_id')).toBe('byo-client-123.apps.googleusercontent.com')
    expect(exchangeForm.get('client_secret')).toBe('mock-byo-client-secret-value')
    expect(exchangeForm.get('code_verifier')).toBe(pkce.codeVerifier)

    const ledgerId = crypto.randomBytes(32).toString('hex')
    const transport = new GoogleDriveTransport({
      oauth,
      ledgerId,
      fetchFn: mockDrive.fetchFn,
      sleepFn: async () => {},
      resumableThresholdBytes: 4096, // Lower threshold for fast multi-chunk test
      resumableChunkBytes: 2048
    })

    await transport.connect()

    // Reject non-opaque filename leaking business metadata!
    await expect(
      transport.upload([
        {
          kind: 'op_batch',
          objectName: '600519-buy-100shares.bin',
          keyEpoch: 1,
          packetSha256: 'a'.repeat(64),
          bytes: Buffer.from('cipher')
        }
      ])
    ).rejects.toThrow(/opaque/i)

    // Test files.generateIds idempotent retry after simulated mid-upload 503 disconnect!
    const batchBytes = Buffer.from('encrypted-op-batch-payload')
    const batchSha = sha256HexBytes(batchBytes)
    mockDrive.setDropNextMultipartAfterCommit(true)
    const [receipt] = await transport.upload([
      {
        kind: 'op_batch',
        objectName: `${crypto.randomUUID()}.bin`,
        keyEpoch: 1,
        packetSha256: batchSha,
        bytes: batchBytes
      }
    ])
    // On retry after 503, the same pre-allocated file ID got 409 and returned alreadyExisted=true (ZERO duplicates!)
    expect(receipt.alreadyExisted).toBe(true)
    const opFiles = [...mockDrive.files.values()].filter((f) => f.bytes.equals(batchBytes))
    expect(opFiles.length).toBe(1)

    // Test chunked resumable upload for large checkpoint (3 chunks with 308 Resume Incomplete!)
    const bigCheckpoint = crypto.randomBytes(5000)
    const [cpReceipt] = await transport.upload([
      {
        kind: 'checkpoint',
        objectName: `${crypto.randomUUID()}.bin`,
        keyEpoch: 1,
        packetSha256: sha256HexBytes(bigCheckpoint),
        bytes: bigCheckpoint
      }
    ])
    const [cpDown] = await transport.download([{ kind: 'checkpoint', objectId: cpReceipt.objectId }])
    expect(Buffer.from(cpDown.bytes).equals(bigCheckpoint)).toBe(true)

    // Test changes.list incremental pull + 410 Gone expired token fallback to full rescan!
    const initialDisc = await transport.discoverChanges({
      remoteChangeToken: null,
      knownVersionVector: {}
    })
    expect(initialDisc.fullRescanPerformed).toBe(true)
    expect(initialDisc.nextChangeToken).toBeTruthy()

    const incDisc = await transport.discoverChanges({
      remoteChangeToken: initialDisc.nextChangeToken,
      knownVersionVector: {}
    })
    expect(incDisc.fullRescanPerformed).toBe(false)

    // Expire token -> triggers 410 -> automatic full rescan fallback!
    mockDrive.expireTokensBefore(9999)
    const rescanDisc = await transport.discoverChanges({
      remoteChangeToken: initialDisc.nextChangeToken,
      knownVersionVector: {}
    })
    expect(rescanDisc.fullRescanPerformed).toBe(true)
    expect(rescanDisc.refs.length).toBeGreaterThanOrEqual(2)

    // Error matrix: 403 storageQuotaExceeded vs 403 insufficientFilePermissions vs 401 refresh
    mockDrive.setForcedNextError(403, {
      error: { message: 'Storage full', errors: [{ reason: 'storageQuotaExceeded' }] }
    })
    await expect(transport.download([{ kind: 'op_batch', objectId: receipt.objectId }])).rejects.toMatchObject({
      code: 'QUOTA_EXCEEDED'
    })

    mockDrive.setForcedNextError(403, {
      error: { message: 'Revoked', errors: [{ reason: 'insufficientFilePermissions' }] }
    })
    await expect(transport.download([{ kind: 'op_batch', objectId: receipt.objectId }])).rejects.toMatchObject({
      code: 'AUTH_REVOKED'
    })

    // 403 rateLimitExceeded auto-retries via backoff and succeeds!
    mockDrive.setForcedNextError(403, {
      error: { message: 'Slow down', errors: [{ reason: 'userRateLimitExceeded' }] }
    })
    const [retryOk] = await transport.download([{ kind: 'op_batch', objectId: receipt.objectId }])
    expect(Buffer.from(retryOk.bytes).equals(batchBytes)).toBe(true)

    // Visible drive.file .gsbackup export: rejected without drive.file scope, succeeds with incremental consent!
    const gsbackup = encodeGsbackupArchive(
      Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(64)]),
      'Backup-Pass-2026!'
    ).frame
    await expect(
      transport.exportVisibleEncryptedBackup({ fileName: 'vault.gsbackup', gsbackupBytes: gsbackup })
    ).rejects.toThrow(/drive\.file/i)

    // Grant incremental drive.file scope
    oauth.saveTokens({ ...tokens, scopes: [GDRIVE_SCOPE_APPDATA, GDRIVE_SCOPE_FILE] })
    const exported = await transport.exportVisibleEncryptedBackup({
      fileName: 'gildstep-2026.gsbackup',
      gsbackupBytes: gsbackup
    })
    expect(exported.fileName).toBe('gildstep-2026.gsbackup')
  })

  it('executes the 5-step BYO Google Cloud Project migration with verified pre-migration .gsbackup and checkpoint read-back', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-byo-migrate-'))
    tempDirs.push(dir)
    const dbPath = path.join(dir, 'vault.db')
    const engine = new SqliteEngine(dbPath)
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real' })

    const bundle = createGildstepSyncEngine({ engine, displayName: 'Desktop-BYO' })
    bundle.operationStore.createSignedLocalOperation({
      ledgerId: bundle.identity.ledgerId,
      actorId: bundle.identity.deviceId,
      actorEpoch: 1,
      ed25519PrivateKeyRaw: bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: bundle.keyManager,
      opType: 'DEPOSIT',
      entityType: 'ledger_event',
      entityId: 'byo-dep-1',
      businessDate: '2026-06-20',
      payload: { accountId: 'acc-1', grossAmount: '5000.00', currency: 'CNY' }
    })

    const newProjectDrive = createMockGoogleDriveApi()
    const oauth = new GoogleDriveOAuth({ fetchFn: newProjectDrive.fetchFn })

    const migration = await migrateGoogleDriveByoProject({
      engine,
      oauth,
      checkpointService: bundle.checkpointService,
      backupDir: path.join(dir, 'backups'),
      recoveryPassphrase: 'BYO-Safe-Passphrase-2026!',
      newClientId: 'new-byo-project.apps.googleusercontent.com',
      newClientSecret: 'mock-new-byo-secret-value',
      bootstrapEpochBytes: Buffer.from(JSON.stringify({ epoch: 1, ledgerId: bundle.identity.ledgerId })),
      activeKeyEpoch: 1,
      localDeviceId: bundle.identity.deviceId,
      authenticateNewProject: async () => ({
        accessToken: 'new-project-access-token',
        refreshToken: 'new-project-refresh-token',
        expiresAtMs: Date.now() + 3600_000,
        scopes: [GDRIVE_SCOPE_APPDATA]
      }),
      createTransportForNewProject: () =>
        new GoogleDriveTransport({
          oauth,
          ledgerId: bundle.identity.ledgerId,
          fetchFn: newProjectDrive.fetchFn,
          sleepFn: async () => {}
        })
    })

    expect(migration.completedSteps).toEqual([
      'integrity_verified',
      'local_gsbackup_verified',
      'byo_credentials_and_oauth_updated',
      'new_project_appdata_initialized',
      'bootstrap_and_checkpoint_verified'
    ])
    expect(fs.existsSync(migration.preMigrationBackupPath)).toBe(true)
    expect(oauth.loadActiveCredentials()?.clientId).toBe('new-byo-project.apps.googleusercontent.com')
    expect(oauth.loadActiveCredentials()?.source).toBe('byo')
    // Local ledger operations remain 100% intact (empty new project was NOT treated as a remote wipe!)
    expect(bundle.operationStore.listAllOperations().length).toBe(1)
  })
})
