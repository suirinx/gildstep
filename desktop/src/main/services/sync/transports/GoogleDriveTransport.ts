// Google Drive REST API v3 Native SyncTransport (Task 14-desktop, docs/sync-protocol-v1.md §8.2).
// - Default sync uses `drive.appdata` ONLY with zero-metadata opaque filenames (`<opaque-vault-id>/{bootstrap,checkpoints,operations,heads,acknowledgements}/<random>.bin`).
// - Optional visible `.gsbackup` export uses incremental opt-in `drive.file` scope ONLY.
// - Supports `changes.list` incremental pull (with `410`/invalid token full-rescan fallback),
//   `files.generateIds` idempotent upload across retries, chunked resumable upload for large checkpoints,
//   explicit `401 / 403 (auth revoked vs storage quota vs rate limit) / 429 / 5xx` backoff, and ACK-gated pruning.

import crypto from 'node:crypto'
import {
  GDRIVE_SCOPE_FILE,
  type GoogleDriveOAuth
} from '../GoogleDriveOAuth'
import {
  createPolicyScopedFetch,
  type PolicyFetchFn
} from '../NetworkPolicies'
import type {
  DiscoveredChanges,
  DownloadedSyncObject,
  EncryptedProgressHead,
  EncryptedSyncObject,
  RemoteObjectRef,
  SyncTransport,
  SyncTransportCapabilities,
  TransportCursor,
  UploadReceipt
} from '../SyncContracts'
import type { PrunableSyncTransport } from '../SyncCoordinator'
import {
  OPAQUE_OBJECT_FOLDERS,
  SyncTransportError,
  computeOpaqueVaultId,
  withExponentialBackoff
} from '../SyncTransport'

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3' as const
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3' as const
const FOLDER_MIME = 'application/vnd.google-apps.folder' as const
const BINARY_MIME = 'application/octet-stream' as const

export const GDRIVE_DEFAULT_RESUMABLE_THRESHOLD_BYTES = 512 * 1024 // 512 KiB
export const GDRIVE_DEFAULT_RESUMABLE_CHUNK_BYTES = 256 * 1024 // 256 KiB (multiple of 256 KiB per Google API spec)

const ALL_SUBFOLDERS: ReadonlyArray<{ kind: RemoteObjectRef['kind']; folder: string }> = [
  { kind: 'bootstrap', folder: OPAQUE_OBJECT_FOLDERS.bootstrap },
  { kind: 'checkpoint', folder: OPAQUE_OBJECT_FOLDERS.checkpoint },
  { kind: 'op_batch', folder: OPAQUE_OBJECT_FOLDERS.op_batch },
  { kind: 'head', folder: OPAQUE_OBJECT_FOLDERS.head },
  { kind: 'ack', folder: OPAQUE_OBJECT_FOLDERS.ack }
]

export interface GoogleDriveTransportOptions {
  oauth: GoogleDriveOAuth
  ledgerId: string
  fetchFn?: PolicyFetchFn
  sleepFn?: (ms: number) => Promise<void>
  randomFn?: () => number
  resumableThresholdBytes?: number
  resumableChunkBytes?: number
  initialVaultFolderId?: string | null
  accountBindingKey?: string | null
  onVaultFolderResolved?: (folderId: string) => void
}

interface DriveFileMeta {
  id: string
  name: string
  parents?: string[]
  size?: string
  md5Checksum?: string
  trashed?: boolean
}

function buildMultipartBody(
  metadata: Record<string, unknown>,
  binaryPayload: Uint8Array,
  boundary: string
): Buffer {
  const part1 = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: ${BINARY_MIME}\r\n\r\n`,
    'utf8'
  )
  const part2 = Buffer.from(binaryPayload)
  const ending = Buffer.from(`\r\n--${boundary}--`, 'utf8')
  return Buffer.concat([part1, part2, ending])
}

export class GoogleDriveTransport implements SyncTransport, PrunableSyncTransport {
  public readonly id = 'google_drive' as const
  public readonly policy = 'GoogleDrivePolicy' as const
  public readonly capabilities: SyncTransportCapabilities = {
    supportsIncrementalChangeFeed: true,
    supportsResumableUpload: true,
    supportsDirectBidirectionalHttp: false,
    supportsConditionalWrite: false,
    maxBatchBytes: 256 * 1024
  }

  public readonly opaqueVaultId: string
  private readonly oauth: GoogleDriveOAuth
  private readonly fetchFn: PolicyFetchFn
  private readonly sleepFn?: (ms: number) => Promise<void>
  private readonly randomFn?: () => number
  private readonly resumableThresholdBytes: number
  private readonly resumableChunkBytes: number
  private readonly accountBindingKey: string | null
  private readonly onVaultFolderResolved?: (folderId: string) => void

  private vaultFolderId: string | null = null
  private readonly subfolderIds = new Map<RemoteObjectRef['kind'], string>()
  private readonly folderIdToKind = new Map<string, RemoteObjectRef['kind']>()
  /** Pre-allocated Drive file IDs keyed by `packetSha256` so retries after disconnect never create duplicates. */
  private readonly allocatedIdsBySha = new Map<string, string>()

  constructor(options: GoogleDriveTransportOptions) {
    this.oauth = options.oauth
    this.opaqueVaultId = computeOpaqueVaultId(options.ledgerId, 'gildstep-gdrive-vault')
    this.fetchFn = createPolicyScopedFetch('GoogleDrivePolicy', options.fetchFn)
    this.sleepFn = options.sleepFn
    this.randomFn = options.randomFn
    this.resumableThresholdBytes =
      options.resumableThresholdBytes ?? GDRIVE_DEFAULT_RESUMABLE_THRESHOLD_BYTES
    this.resumableChunkBytes =
      options.resumableChunkBytes ?? GDRIVE_DEFAULT_RESUMABLE_CHUNK_BYTES
    this.accountBindingKey = options.accountBindingKey?.trim() || null
    this.vaultFolderId = options.initialVaultFolderId?.trim() || null
    this.onVaultFolderResolved = options.onVaultFolderResolved
  }

  public get deliveryScope(): string {
    if (this.vaultFolderId) return this.vaultFolderId
    return this.accountBindingKey
      ? `${this.opaqueVaultId}:${this.accountBindingKey}`
      : this.opaqueVaultId
  }

  public async connect(): Promise<void> {
    // Resolve root + ALL 5 subfolders into local staging first; only publish vaultFolderId once full connect succeeds
    const resolvedRootId = await this.findOrCreateAppDataFolder(this.opaqueVaultId, 'appDataFolder')
    const stagedSubfolders = new Map<RemoteObjectRef['kind'], string>()
    const stagedReverse = new Map<string, RemoteObjectRef['kind']>()
    for (const sub of ALL_SUBFOLDERS) {
      const id = await this.findOrCreateAppDataFolder(sub.folder, resolvedRootId)
      stagedSubfolders.set(sub.kind, id)
      stagedReverse.set(id, sub.kind)
    }
    this.vaultFolderId = resolvedRootId
    this.subfolderIds.clear()
    this.folderIdToKind.clear()
    for (const [k, v] of stagedSubfolders) this.subfolderIds.set(k, v)
    for (const [k, v] of stagedReverse) this.folderIdToKind.set(k, v)
    this.onVaultFolderResolved?.(resolvedRootId)
  }

  public async disconnect(): Promise<void> {
    // Stateless HTTPS REST client
  }

  /**
   * Incremental discovery via Drive v3 `changes.list` (`spaces=appDataFolder`).
   * If `startPageToken` is absent or expired (`410 Gone` / invalid token), cleanly falls back
   * to full folder reconciliation (`fullRescanPerformed = true`) and fetches a fresh startPageToken.
   */
  public async discoverChanges(cursor: TransportCursor): Promise<DiscoveredChanges> {
    if (!this.vaultFolderId) {
      await this.connect()
    }

    if (cursor.remoteChangeToken) {
      try {
        const refs: RemoteObjectRef[] = []
        let pageToken: string | undefined = cursor.remoteChangeToken
        let nextToken: string | null = cursor.remoteChangeToken

        while (pageToken) {
          const qs = new URLSearchParams({
            spaces: 'appDataFolder',
            pageToken,
            fields: 'nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,parents,size,trashed))'
          })
          const resp = await this.authorizedDriveRequest(`${DRIVE_API_BASE}/changes?${qs.toString()}`, {
            method: 'GET'
          })
          const json = (await resp.json()) as {
            nextPageToken?: string
            newStartPageToken?: string
            changes?: Array<{ fileId: string; removed?: boolean; file?: DriveFileMeta }>
          }

          for (const ch of json.changes ?? []) {
            if (ch.removed || !ch.file || ch.file.trashed) continue
            const kind = this.classifyFileKind(ch.file)
            if (!kind) continue
            refs.push({
              kind,
              objectId: ch.file.id,
              sizeBytes: ch.file.size ? Number.parseInt(ch.file.size, 10) : undefined
            })
          }
          pageToken = json.nextPageToken
          if (json.newStartPageToken) {
            nextToken = json.newStartPageToken
          }
        }

        return {
          refs,
          nextChangeToken: nextToken,
          fullRescanPerformed: false
        }
      } catch (err) {
        if (!(err instanceof SyncTransportError) || err.code !== 'TOKEN_EXPIRED') {
          throw err
        }
        // 410 Gone / invalid startPageToken -> fall through cleanly to full folder listing rescan!
      }
    }

    // Changes made while listing folders must remain in the next incremental feed.
    const freshStartToken = await this.fetchStartPageToken()
    const refs = await this.fullFolderListRescan()
    return {
      refs,
      nextChangeToken: freshStartToken,
      fullRescanPerformed: true
    }
  }

  /**
   * Uploads opaque encrypted blobs to `appDataFolder/<opaque-vault-id>/<folder>/<random>.bin`.
   * Pre-allocates Drive file IDs via `files.generateIds` so retry after disconnect is 100% idempotent,
   * and switches to chunked resumable upload (`uploadType=resumable`) for large checkpoints.
   */
  public async upload(objects: readonly EncryptedSyncObject[]): Promise<UploadReceipt[]> {
    if (!this.vaultFolderId) {
      await this.connect()
    }
    if (objects.length === 0) return []

    // Pre-allocate remote IDs via files.generateIds for objects that don't yet have one
    const needIds = objects.filter((o) => !this.allocatedIdsBySha.has(o.packetSha256))
    if (needIds.length > 0) {
      const generated = await this.generateDriveFileIds(needIds.length)
      for (let i = 0; i < needIds.length; i++) {
        if (generated[i]) {
          this.allocatedIdsBySha.set(needIds[i].packetSha256, generated[i])
        }
      }
    }

    const receipts: UploadReceipt[] = []
    for (const obj of objects) {
      this.assertOpaqueFilename(obj.objectName)
      const parentId = this.subfolderIds.get(obj.kind)
      if (!parentId) {
        throw new SyncTransportError('SERVER_ERROR', `Missing appDataFolder parent for ${obj.kind}`)
      }
      const preAllocatedId = this.allocatedIdsBySha.get(obj.packetSha256)

      const useResumable =
        obj.kind === 'checkpoint' && obj.bytes.byteLength >= this.resumableThresholdBytes

      let receipt: UploadReceipt
      if (useResumable) {
        receipt = await this.uploadResumable(obj, parentId, preAllocatedId)
      } else {
        receipt = await this.uploadMultipart(obj, parentId, preAllocatedId)
      }
      receipts.push(receipt)
    }

    return receipts
  }

  public async download(refs: readonly RemoteObjectRef[]): Promise<DownloadedSyncObject[]> {
    const out: DownloadedSyncObject[] = []
    for (const ref of refs) {
      const resp = await this.authorizedDriveRequest(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(ref.objectId)}?alt=media`,
        { method: 'GET' }
      )
      const bytes = new Uint8Array(await resp.arrayBuffer())
      out.push({
        ref,
        bytes,
        etag: resp.headers.get('etag')
      })
    }
    return out
  }

  /**
   * Publishes opaque encrypted head/ack (`heads/<opaque-device-id>.bin` or `acknowledgements/<opaque-device-id>.bin`).
   * Updates existing file in-place via PATCH or creates if absent.
   */
  public async publishProgress(progress: EncryptedProgressHead): Promise<void> {
    if (!this.vaultFolderId) {
      await this.connect()
    }
    const parentId = this.subfolderIds.get(progress.kind)
    if (!parentId) {
      throw new SyncTransportError('SERVER_ERROR', `Missing folder for ${progress.kind}`)
    }
    const fileName = `${progress.deviceIdHash}.bin`
    this.assertOpaqueFilename(fileName)

    const existing = await this.findFileByNameInParent(fileName, parentId)
    if (existing) {
      await this.authorizedDriveRequest(
        `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(existing.id)}?uploadType=media`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': BINARY_MIME },
          body: Buffer.from(progress.bytes)
        }
      )
      return
    }

    const boundary = `gildstep_${crypto.randomBytes(8).toString('hex')}`
    const body = buildMultipartBody(
      { name: fileName, parents: [parentId] },
      progress.bytes,
      boundary
    )
    await this.authorizedDriveRequest(`${DRIVE_UPLOAD_BASE}/files?uploadType=multipart`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body
    })
  }

  /**
   * Deletes obsolete remote chunks ONLY when called by ACK-gated CheckpointService pruning.
   */
  public async deleteObjects(objectIds: readonly string[]): Promise<void> {
    for (const id of objectIds) {
      try {
        await this.authorizedDriveRequest(
          `${DRIVE_API_BASE}/files/${encodeURIComponent(id)}`,
          { method: 'DELETE' }
        )
      } catch (err) {
        if (err instanceof SyncTransportError && err.code === 'NOT_FOUND') continue
        throw err
      }
    }
  }

  /**
   * Optional visible cloud backup export using incremental opt-in `drive.file` scope ONLY.
   * Writes ONLY passphrase-encrypted `.gsbackup` archives (never raw SQLite or plaintext JSON).
   */
  public async exportVisibleEncryptedBackup(input: {
    fileName: string
    gsbackupBytes: Uint8Array
  }): Promise<{ fileId: string; fileName: string }> {
    if (!this.oauth.hasScope(GDRIVE_SCOPE_FILE)) {
      throw new SyncTransportError(
        'AUTH_REQUIRED',
        'Visible Drive backup export requires incremental user consent for drive.file scope',
        { retryable: false }
      )
    }
    if (!input.fileName.endsWith('.gsbackup')) {
      throw new SyncTransportError(
        'POLICY_VIOLATION',
        'Visible Google Drive export only permits passphrase-encrypted .gsbackup files',
        { retryable: false }
      )
    }
    // Verify GSBACKUP magic header before uploading to visible Drive folder
    const magic = Buffer.from(input.gsbackupBytes.subarray(0, 8)).toString('ascii')
    if (magic !== 'GSBACKUP') {
      throw new SyncTransportError(
        'POLICY_VIOLATION',
        'Refusing to export unencrypted payload to Google Drive (missing GSBACKUP header)',
        { retryable: false }
      )
    }

    const boundary = `gildstep_bkp_${crypto.randomBytes(8).toString('hex')}`
    const body = buildMultipartBody(
      { name: input.fileName, mimeType: BINARY_MIME },
      input.gsbackupBytes,
      boundary
    )
    const resp = await this.authorizedDriveRequest(
      `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name`,
      {
        method: 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body
      }
    )
    const json = (await resp.json()) as { id: string; name: string }
    return { fileId: json.id, fileName: json.name }
  }

  // --- Internal Google Drive REST v3 helpers ---

  private assertOpaqueFilename(name: string): void {
    // Enforce zero-metadata naming: only `epoch-<N>.bin`, `<uuid>.bin`, or `<hex>.bin`
    const validOpaque =
      /^epoch-\d+\.bin$/.test(name) ||
      /^[a-f0-9-]{16,64}\.bin$/i.test(name)
    if (!validOpaque) {
      throw new SyncTransportError(
        'POLICY_VIOLATION',
        `Google Drive filename must be opaque (zero business metadata): ${name}`,
        { retryable: false }
      )
    }
  }

  private classifyFileKind(file: DriveFileMeta): RemoteObjectRef['kind'] | null {
    for (const parent of file.parents ?? []) {
      const kind = this.folderIdToKind.get(parent)
      if (kind) return kind
    }
    return null
  }

  private async findOrCreateAppDataFolder(name: string, parentId: string): Promise<string> {
    const existing = await this.findFileByNameInParent(name, parentId, FOLDER_MIME)
    if (existing) return existing.id

    const resp = await this.authorizedDriveRequest(`${DRIVE_API_BASE}/files?fields=id,name`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        name,
        mimeType: FOLDER_MIME,
        parents: [parentId]
      })
    })
    const created = (await resp.json()) as { id: string }
    return created.id
  }

  private async findFileByNameInParent(
    name: string,
    parentId: string,
    mimeType?: string
  ): Promise<DriveFileMeta | null> {
    const escapedName = name.replace(/'/g, "\\'")
    let q = `name = '${escapedName}' and '${parentId}' in parents and trashed = false`
    if (mimeType) q += ` and mimeType = '${mimeType}'`
    const qs = new URLSearchParams({
      spaces: 'appDataFolder',
      q,
      fields: 'files(id,name,parents,size)'
    })
    const resp = await this.authorizedDriveRequest(`${DRIVE_API_BASE}/files?${qs.toString()}`, {
      method: 'GET'
    })
    const json = (await resp.json()) as { files?: DriveFileMeta[] }
    return json.files?.[0] ?? null
  }

  private async fullFolderListRescan(): Promise<RemoteObjectRef[]> {
    const refs: RemoteObjectRef[] = []
    for (const sub of ALL_SUBFOLDERS) {
      const folderId = this.subfolderIds.get(sub.kind)
      if (!folderId) continue
      let pageToken: string | undefined
      do {
        const qs = new URLSearchParams({
          spaces: 'appDataFolder',
          q: `'${folderId}' in parents and trashed = false`,
          fields: 'nextPageToken,files(id,name,parents,size)'
        })
        if (pageToken) qs.set('pageToken', pageToken)
        const resp = await this.authorizedDriveRequest(`${DRIVE_API_BASE}/files?${qs.toString()}`, {
          method: 'GET'
        })
        const json = (await resp.json()) as { nextPageToken?: string; files?: DriveFileMeta[] }
        for (const f of json.files ?? []) {
          if (!f.name.endsWith('.bin')) continue
          refs.push({
            kind: sub.kind,
            objectId: f.id,
            sizeBytes: f.size ? Number.parseInt(f.size, 10) : undefined
          })
        }
        pageToken = json.nextPageToken
      } while (pageToken)
    }
    return refs
  }

  private async fetchStartPageToken(): Promise<string> {
    const qs = new URLSearchParams({ spaces: 'appDataFolder' })
    const resp = await this.authorizedDriveRequest(
      `${DRIVE_API_BASE}/changes/startPageToken?${qs.toString()}`,
      { method: 'GET' }
    )
    const json = (await resp.json()) as { startPageToken: string }
    return json.startPageToken
  }

  private async generateDriveFileIds(count: number): Promise<string[]> {
    const qs = new URLSearchParams({
      count: String(Math.min(100, Math.max(1, count))),
      space: 'appDataFolder'
    })
    const resp = await this.authorizedDriveRequest(
      `${DRIVE_API_BASE}/files/generateIds?${qs.toString()}`,
      { method: 'GET' }
    )
    const json = (await resp.json()) as { ids?: string[] }
    return json.ids ?? []
  }

  private async uploadMultipart(
    obj: EncryptedSyncObject,
    parentId: string,
    preAllocatedId?: string
  ): Promise<UploadReceipt> {
    const boundary = `gildstep_${crypto.randomBytes(8).toString('hex')}`
    const metadata: Record<string, unknown> = {
      name: obj.objectName,
      parents: [parentId]
    }
    if (preAllocatedId) {
      metadata.id = preAllocatedId
    }
    const body = buildMultipartBody(metadata, obj.bytes, boundary)

    try {
      const resp = await this.authorizedDriveRequest(
        `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name`,
        {
          method: 'POST',
          headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
          body
        }
      )
      const json = (await resp.json()) as { id: string; name: string }
      return {
        objectId: json.id,
        objectName: obj.objectName,
        packetSha256: obj.packetSha256,
        alreadyExisted: false
      }
    } catch (err) {
      if (err instanceof SyncTransportError && err.httpStatus === 409 && preAllocatedId) {
        // Idempotent retry after mid-upload disconnect: file with pre-allocated ID already exists!
        return {
          objectId: preAllocatedId,
          objectName: obj.objectName,
          packetSha256: obj.packetSha256,
          alreadyExisted: true
        }
      }
      throw err
    }
  }

  private async uploadResumable(
    obj: EncryptedSyncObject,
    parentId: string,
    preAllocatedId?: string
  ): Promise<UploadReceipt> {
    const metadata: Record<string, unknown> = {
      name: obj.objectName,
      parents: [parentId]
    }
    if (preAllocatedId) metadata.id = preAllocatedId

    const initResp = await this.authorizedDriveRequest(
      `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&fields=id,name`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': BINARY_MIME,
          'X-Upload-Content-Length': String(obj.bytes.byteLength)
        },
        body: JSON.stringify(metadata)
      }
    )
    const sessionUri = initResp.headers.get('location')
    if (!sessionUri) {
      throw new SyncTransportError('SERVER_ERROR', 'Drive resumable upload missing Location header')
    }

    const total = obj.bytes.byteLength
    let offset = 0
    let finalId = preAllocatedId ?? ''

    while (offset < total) {
      const end = Math.min(total, offset + this.resumableChunkBytes)
      const chunk = obj.bytes.subarray(offset, end)
      const resp = await this.authorizedDriveRequest(sessionUri, {
        method: 'PUT',
        headers: {
          'Content-Type': BINARY_MIME,
          'Content-Range': `bytes ${offset}-${end - 1}/${total}`
        },
        body: Buffer.from(chunk),
        allowStatus308: true
      })

      if (resp.status === 308) {
        const rangeHeader = resp.headers.get('range')
        if (rangeHeader) {
          const m = /bytes=0-(\d+)/.exec(rangeHeader)
          if (m) {
            offset = Number.parseInt(m[1], 10) + 1
            continue
          }
        }
        offset = end
        continue
      }

      const json = (await resp.json()) as { id?: string }
      if (json.id) finalId = json.id
      offset = end
    }

    return {
      objectId: finalId,
      objectName: obj.objectName,
      packetSha256: obj.packetSha256,
      alreadyExisted: false
    }
  }

  private async authorizedDriveRequest(
    url: string,
    init: RequestInit & { allowStatus308?: boolean }
  ): Promise<Response> {
    let refreshedOn401 = false

    return withExponentialBackoff(
      async () => {
        const token = await this.oauth.getValidAccessToken(refreshedOn401)
        const headers = new Headers(init.headers)
        headers.set('Authorization', `Bearer ${token}`)
        const resp = await this.fetchFn(url, {
          ...init,
          headers
        })

        if (resp.ok || (init.allowStatus308 && resp.status === 308)) {
          return resp
        }

        const retryAfterRaw = resp.headers.get('retry-after')
        const retryAfterMs = retryAfterRaw ? Number.parseInt(retryAfterRaw, 10) * 1000 : undefined

        if (resp.status === 401) {
          if (!refreshedOn401) {
            refreshedOn401 = true
            throw new SyncTransportError('RATE_LIMITED', 'Access token expired; refreshing once', {
              httpStatus: 401,
              retryAfterMs: 0,
              retryable: true
            })
          }
          throw new SyncTransportError('AUTH_REQUIRED', 'Google Drive authorization failed (401)', {
            httpStatus: 401,
            retryable: false
          })
        }

        const text = await resp.text()
        let reason = ''
        let message = text
        try {
          const parsed = JSON.parse(text) as {
            error?: { message?: string; errors?: Array<{ reason?: string }> }
          }
          reason = parsed.error?.errors?.[0]?.reason ?? ''
          message = parsed.error?.message ?? text
        } catch {
          // keep raw text
        }

        if (resp.status === 403) {
          // Explicitly distinguish quota vs rate limit vs auth/permission revoked!
          if (reason === 'storageQuotaExceeded') {
            throw new SyncTransportError(
              'QUOTA_EXCEEDED',
              `Google Drive storage quota exceeded: ${message}`,
              { httpStatus: 403, retryable: false }
            )
          }
          if (
            reason === 'rateLimitExceeded' ||
            reason === 'userRateLimitExceeded' ||
            reason === 'sharingRateLimitExceeded'
          ) {
            throw new SyncTransportError(
              'RATE_LIMITED',
              `Google Drive rate limit exceeded (${reason}): ${message}`,
              { httpStatus: 403, retryAfterMs, retryable: true }
            )
          }
          throw new SyncTransportError(
            'AUTH_REVOKED',
            `Google Drive permission denied or revoked (${reason || 'forbidden'}): ${message}`,
            { httpStatus: 403, retryable: false }
          )
        }

        if (resp.status === 404) {
          throw new SyncTransportError('NOT_FOUND', `Google Drive object not found: ${message}`, {
            httpStatus: 404,
            retryable: false
          })
        }
        if (resp.status === 409) {
          throw new SyncTransportError('CONFLICT_412', `Google Drive file ID conflict: ${message}`, {
            httpStatus: 409,
            retryable: false
          })
        }
        if (resp.status === 410 || (resp.status === 400 && /pageToken|invalid.*token/i.test(message))) {
          throw new SyncTransportError(
            'TOKEN_EXPIRED',
            `Google Drive change pageToken expired: ${message}`,
            { httpStatus: resp.status, retryable: false }
          )
        }
        if (resp.status === 429) {
          throw new SyncTransportError('RATE_LIMITED', `Google Drive 429 Too Many Requests`, {
            httpStatus: 429,
            retryAfterMs,
            retryable: true
          })
        }

        throw new SyncTransportError(
          'SERVER_ERROR',
          `Google Drive API error HTTP ${resp.status}: ${message}`,
          { httpStatus: resp.status, retryAfterMs, retryable: resp.status >= 500 }
        )
      },
      {
        maxAttempts: 4,
        baseDelayMs: 200,
        maxDelayMs: 5_000,
        sleepFn: this.sleepFn,
        randomFn: this.randomFn
      }
    )
  }
}
