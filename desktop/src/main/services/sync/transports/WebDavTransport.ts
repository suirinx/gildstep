// HTTPS WebDAV SyncTransport under isolated WebDavPolicy (docs/sync-protocol-v1.md §8.5).
// Enforces zero 3xx redirects, zero URL-embedded credentials, strict credential scope binding,
// opaque object hierarchy, and RFC 9110 ETag + If-Match conditional writes (412 -> pull & merge).

import {
  assertPolicyOutboundUrl,
  computeWebDavCredentialBindingKey,
  computeWebDavDeliveryScope,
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
  computeOpaqueVaultId
} from '../SyncTransport'

export interface WebDavTransportOptions {
  baseUrl: string
  username: string
  password: string
  /** Optional pinned credential scope key; fails closed if URL/username changes unexpectedly. */
  expectedCredentialBindingKey?: string
  ledgerId: string
  allowPlaintextLanHttp?: boolean
  fetchFn?: PolicyFetchFn
  sleepFn?: (ms: number) => Promise<void>
  maxRetries?: number
  baseRetryDelayMs?: number
}

const ALL_SUBFOLDERS: ReadonlyArray<{ kind: RemoteObjectRef['kind']; folder: string }> = [
  { kind: 'bootstrap', folder: OPAQUE_OBJECT_FOLDERS.bootstrap },
  { kind: 'checkpoint', folder: OPAQUE_OBJECT_FOLDERS.checkpoint },
  { kind: 'op_batch', folder: OPAQUE_OBJECT_FOLDERS.op_batch },
  { kind: 'head', folder: OPAQUE_OBJECT_FOLDERS.head },
  { kind: 'ack', folder: OPAQUE_OBJECT_FOLDERS.ack }
]

function parsePropfindResponses(xml: string): Array<{
  href: string
  etag: string | null
  sizeBytes: number | null
}> {
  const results: Array<{ href: string; etag: string | null; sizeBytes: number | null }> = []
  const respRegex = /<(?:[a-zA-Z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi
  let m: RegExpExecArray | null
  while ((m = respRegex.exec(xml)) !== null) {
    const block = m[1]
    const hrefMatch = /<(?:[a-zA-Z0-9_-]+:)?href\b[^>]*>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?href>/i.exec(block)
    if (!hrefMatch) continue
    const etagMatch = /<(?:[a-zA-Z0-9_-]+:)?getetag\b[^>]*>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?getetag>/i.exec(block)
    const sizeMatch =
      /<(?:[a-zA-Z0-9_-]+:)?getcontentlength\b[^>]*>(\d+)<\/(?:[a-zA-Z0-9_-]+:)?getcontentlength>/i.exec(
        block
      )
    results.push({
      href: decodeURIComponent(hrefMatch[1].trim()),
      etag: etagMatch ? etagMatch[1].trim() : null,
      sizeBytes: sizeMatch ? Number.parseInt(sizeMatch[1], 10) : null
    })
  }
  return results
}

export class WebDavTransport implements SyncTransport, PrunableSyncTransport {
  public readonly id = 'webdav' as const
  public readonly policy = 'WebDavPolicy' as const
  public readonly capabilities: SyncTransportCapabilities = {
    supportsIncrementalChangeFeed: false,
    supportsResumableUpload: false,
    supportsDirectBidirectionalHttp: false,
    supportsConditionalWrite: true,
    maxBatchBytes: 256 * 1024
  }

  public readonly credentialBindingKey: string
  private readonly baseUrl: string
  private readonly opaqueVaultId: string
  private readonly authHeader: string
  private readonly fetchFn: PolicyFetchFn
  private readonly sleepFn: (ms: number) => Promise<void>
  private readonly maxRetries: number
  private readonly baseRetryDelayMs: number
  private readonly etagCache = new Map<string, string>()

  constructor(options: WebDavTransportOptions) {
    const validated = assertPolicyOutboundUrl('WebDavPolicy', options.baseUrl, {
      allowPlaintextLanHttp: options.allowPlaintextLanHttp
    })
    this.baseUrl = validated.toString().replace(/\/+$/, '')
    this.credentialBindingKey = computeWebDavCredentialBindingKey(this.baseUrl, options.username)

    if (
      options.expectedCredentialBindingKey &&
      options.expectedCredentialBindingKey !== this.credentialBindingKey
    ) {
      throw new SyncTransportError(
        'POLICY_VIOLATION',
        'WebDAV credential scope mismatch (protocol/host/port/username/path binding violation)',
        { retryable: false }
      )
    }

    this.opaqueVaultId = computeOpaqueVaultId(options.ledgerId, 'gildstep-webdav-vault')
    this.authHeader = `Basic ${Buffer.from(`${options.username}:${options.password}`, 'utf8').toString('base64')}`
    this.fetchFn = createPolicyScopedFetch('WebDavPolicy', options.fetchFn, {
      allowPlaintextLanHttp: options.allowPlaintextLanHttp
    })
    this.sleepFn =
      options.sleepFn ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.maxRetries = Math.max(0, Math.min(5, options.maxRetries ?? 3))
    this.baseRetryDelayMs = Math.max(1, Math.min(2000, options.baseRetryDelayMs ?? 150))
  }

  public getVaultRootUrl(): string {
    return `${this.baseUrl}/${this.opaqueVaultId}`
  }

  private objectUrl(kind: RemoteObjectRef['kind'], fileName: string): string {
    const folder = OPAQUE_OBJECT_FOLDERS[kind]
    return `${this.getVaultRootUrl()}/${folder}/${encodeURIComponent(fileName)}`
  }

  public get deliveryScope(): string {
    return computeWebDavDeliveryScope(this.credentialBindingKey)
  }

  public async connect(): Promise<void> {
    // Ensure opaque vault root and 5 opaque subfolders exist (MKCOL is idempotent on 201/405)
    await this.ensureCollection(this.getVaultRootUrl())
    for (const sub of ALL_SUBFOLDERS) {
      await this.ensureCollection(`${this.getVaultRootUrl()}/${sub.folder}`)
    }
  }

  public async disconnect(): Promise<void> {
    // Stateless HTTP transport
  }

  private async fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
    let lastResp!: Response
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const resp = await this.fetchFn(url, init)
      lastResp = resp
      if ((resp.status === 423 || resp.status === 503) && attempt < this.maxRetries) {
        const retryAfterRaw = resp.headers?.get?.('retry-after')
        let delayMs = Math.min(2000, this.baseRetryDelayMs * 2 ** attempt)
        if (retryAfterRaw && /^\d+$/.test(retryAfterRaw.trim())) {
          delayMs = Math.min(5000, Math.max(delayMs, Number.parseInt(retryAfterRaw.trim(), 10) * 1000))
        }
        await this.sleepFn(delayMs)
        continue
      }
      return resp
    }
    return lastResp
  }

  private getParentCollectionUrl(collectionUrl: string): string | null {
    try {
      const parsed = new URL(collectionUrl)
      const segments = parsed.pathname.split('/').filter((s) => s.length > 0)
      if (segments.length <= 1) return null
      segments.pop()
      parsed.pathname = `/${segments.join('/')}`
      return parsed.toString().replace(/\/+$/, '')
    } catch {
      return null
    }
  }

  private async ensureCollection(collectionUrl: string, depth = 0): Promise<void> {
    const resp = await this.fetchWithRetry(collectionUrl, {
      method: 'MKCOL',
      headers: { Authorization: this.authHeader }
    })
    if (resp.status === 201 || resp.status === 200 || resp.status === 204 || resp.status === 405) {
      return
    }
    // RFC 4918 §9.3.1: 409 Conflict means one or more intermediate parent collections are missing
    if (resp.status === 409 && depth < 8) {
      const parentUrl = this.getParentCollectionUrl(collectionUrl)
      if (parentUrl && parentUrl !== collectionUrl) {
        await this.ensureCollection(parentUrl, depth + 1)
        const retryResp = await this.fetchWithRetry(collectionUrl, {
          method: 'MKCOL',
          headers: { Authorization: this.authHeader }
        })
        if (
          retryResp.status === 201 ||
          retryResp.status === 200 ||
          retryResp.status === 204 ||
          retryResp.status === 405
        ) {
          return
        }
        this.throwForStatus(retryResp.status, `MKCOL ${collectionUrl} failed`)
      }
    }
    this.throwForStatus(resp.status, `MKCOL ${collectionUrl} failed`)
  }

  public async discoverChanges(_cursor: TransportCursor): Promise<DiscoveredChanges> {
    const refs: RemoteObjectRef[] = []
    for (const sub of ALL_SUBFOLDERS) {
      const folderUrl = `${this.getVaultRootUrl()}/${sub.folder}/`
      const resp = await this.fetchWithRetry(folderUrl, {
        method: 'PROPFIND',
        headers: {
          Authorization: this.authHeader,
          Depth: '1',
          'Content-Type': 'application/xml; charset=utf-8'
        },
        body:
          '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/><d:getcontentlength/></d:prop></d:propfind>'
      })
      if (resp.status === 404) continue
      if (resp.status !== 207 && !resp.ok) {
        this.throwForStatus(resp.status, `PROPFIND ${sub.folder} failed`)
      }
      const xml = await resp.text()
      for (const entry of parsePropfindResponses(xml)) {
        const cleanHref = entry.href.replace(/\/+$/, '')
        const fileName = cleanHref.split('/').pop() ?? ''
        if (!fileName || !fileName.endsWith('.bin')) continue
        const objectId = `${sub.folder}/${fileName}`
        if (entry.etag) this.etagCache.set(objectId, entry.etag)
        refs.push({
          kind: sub.kind,
          objectId,
          etag: entry.etag,
          sizeBytes: entry.sizeBytes ?? undefined
        })
      }
    }
    return {
      refs,
      nextChangeToken: null,
      fullRescanPerformed: true
    }
  }

  public async upload(objects: readonly EncryptedSyncObject[]): Promise<UploadReceipt[]> {
    const receipts: UploadReceipt[] = []
    for (const obj of objects) {
      const folder = OPAQUE_OBJECT_FOLDERS[obj.kind]
      const objectId = `${folder}/${obj.objectName}`
      const url = this.objectUrl(obj.kind, obj.objectName)
      const headers: Record<string, string> = {
        Authorization: this.authHeader,
        'Content-Type': 'application/octet-stream'
      }
      if (obj.expectedEtag) {
        headers['If-Match'] = obj.expectedEtag
      } else if (obj.kind === 'op_batch' || obj.kind === 'checkpoint') {
        headers['If-None-Match'] = '*'
      }

      const resp = await this.fetchWithRetry(url, {
        method: 'PUT',
        headers,
        body: Buffer.from(obj.bytes)
      })

      if (resp.status === 412) {
        if (!obj.expectedEtag && (obj.kind === 'op_batch' || obj.kind === 'checkpoint')) {
          // Idempotent immutable chunk already exists on remote
          receipts.push({
            objectId,
            objectName: obj.objectName,
            packetSha256: obj.packetSha256,
            etag: resp.headers.get('etag'),
            alreadyExisted: true
          })
          continue
        }
        throw new SyncTransportError(
          'CONFLICT_412',
          `WebDAV conditional write failed (412 Precondition Failed) for ${objectId}`,
          { httpStatus: 412, retryable: false }
        )
      }

      if (!resp.ok) {
        this.throwForStatus(resp.status, `PUT ${objectId} failed`)
      }

      const newEtag = resp.headers.get('etag')?.trim() || null
      if (newEtag) {
        this.etagCache.set(objectId, newEtag)
      } else {
        this.etagCache.delete(objectId)
      }
      receipts.push({
        objectId,
        objectName: obj.objectName,
        packetSha256: obj.packetSha256,
        etag: newEtag,
        alreadyExisted: false
      })
    }
    return receipts
  }

  public async download(refs: readonly RemoteObjectRef[]): Promise<DownloadedSyncObject[]> {
    const results: DownloadedSyncObject[] = []
    for (const ref of refs) {
      const url = `${this.getVaultRootUrl()}/${ref.objectId}`
      const resp = await this.fetchWithRetry(url, {
        method: 'GET',
        headers: { Authorization: this.authHeader }
      })
      if (resp.status === 404) continue
      if (!resp.ok) {
        this.throwForStatus(resp.status, `GET ${ref.objectId} failed`)
      }
      const bytes = new Uint8Array(await resp.arrayBuffer())
      const etag = resp.headers.get('etag') ?? ref.etag ?? null
      if (etag) this.etagCache.set(ref.objectId, etag)
      results.push({ ref, bytes, etag })
    }
    return results
  }

  /**
   * Publishes encrypted head/ack with RFC 9110 `If-Match` when an existing ETag is known.
   * On `412 Precondition Failed`, throws `CONFLICT_412` so SyncCoordinator pulls & merges instead of clobbering.
   */
  public async publishProgress(progress: EncryptedProgressHead): Promise<void> {
    const folder = OPAQUE_OBJECT_FOLDERS[progress.kind]
    const fileName = `${progress.deviceIdHash}.bin`
    const objectId = `${folder}/${fileName}`
    const url = this.objectUrl(progress.kind, fileName)
    const headers: Record<string, string> = {
      Authorization: this.authHeader,
      'Content-Type': 'application/octet-stream'
    }
    const expectedEtag = progress.expectedEtag ?? this.etagCache.get(objectId)
    if (expectedEtag) {
      headers['If-Match'] = expectedEtag
    }

    const resp = await this.fetchWithRetry(url, {
      method: 'PUT',
      headers,
      body: Buffer.from(progress.bytes)
    })

    if (resp.status === 412) {
      throw new SyncTransportError(
        'CONFLICT_412',
        `WebDAV If-Match ETag precondition failed on ${objectId}; pull-and-merge required`,
        { httpStatus: 412, retryable: false }
      )
    }
    if (!resp.ok) {
      this.throwForStatus(resp.status, `PUT ${objectId} failed`)
    }
    // NEVER fabricate a fake ETag when server omits ETag on PUT (would cause permanent 412 loops on next If-Match)
    const newEtag = resp.headers.get('etag')?.trim() || null
    if (newEtag) {
      this.etagCache.set(objectId, newEtag)
    } else {
      this.etagCache.delete(objectId)
    }
  }

  public async deleteObjects(objectIds: readonly string[]): Promise<void> {
    for (const objectId of objectIds) {
      const url = `${this.getVaultRootUrl()}/${objectId}`
      const resp = await this.fetchWithRetry(url, {
        method: 'DELETE',
        headers: { Authorization: this.authHeader }
      })
      if (resp.status === 404 || resp.ok) {
        this.etagCache.delete(objectId)
        continue
      }
      this.throwForStatus(resp.status, `DELETE ${objectId} failed`)
    }
  }

  private throwForStatus(status: number, context: string): never {
    if (status === 401 || status === 403) {
      throw new SyncTransportError('AUTH_REQUIRED', `${context} (HTTP ${status})`, {
        httpStatus: status,
        retryable: false
      })
    }
    if (status === 423) {
      throw new SyncTransportError('SERVER_ERROR', `${context} (HTTP 423 Locked)`, {
        httpStatus: 423,
        retryable: true
      })
    }
    if (status === 429) {
      throw new SyncTransportError('RATE_LIMITED', `${context} (HTTP 429)`, {
        httpStatus: 429,
        retryable: true
      })
    }
    if (status === 507) {
      throw new SyncTransportError('QUOTA_EXCEEDED', `${context} (HTTP 507 Insufficient Storage)`, {
        httpStatus: 507,
        retryable: false
      })
    }
    throw new SyncTransportError('SERVER_ERROR', `${context} (HTTP ${status})`, {
      httpStatus: status,
      retryable: status >= 500
    })
  }
}
