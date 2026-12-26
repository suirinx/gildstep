// S3-Compatible Encrypted Object-Storage SyncTransport (`s3_compatible`, docs/V1_4_CONTRACT.md Section E).
// Zero AWS SDK dependencies — pure Node `node:crypto` AWS SigV4 (`awsSigV4.ts`).
// Cloud holds ONLY E2E-encrypted GSOP1 ciphertext under opaque vault prefix
// `<normalizedPrefix><SHA-256("gildstep-s3-vault:"+ledgerId).slice(0,32)>/`.

import crypto from 'node:crypto'
import {
  assertPolicyOutboundUrl,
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
import {
  formatAmzDate,
  signAwsSigV4Request,
  validateS3BucketName,
  type S3AddressingStyle
} from '../awsSigV4'

export interface S3CompatibleTransportOptions {
  endpointUrl: string
  region: string
  bucket: string
  prefix?: string
  addressingStyle: S3AddressingStyle
  accessKeyId: string
  secretAccessKey: string
  ledgerId: string
  fetchFn?: PolicyFetchFn
  nowProvider?: () => Date
  sleepFn?: (ms: number) => Promise<void>
  maxRetries?: number
  baseRetryDelayMs?: number
  requestTimeoutMs?: number
  maxListPages?: number
}

const DEFAULT_S3_REQUEST_TIMEOUT_MS = 60_000
const DEFAULT_S3_MAX_LIST_PAGES = 100

const FOLDER_TO_KIND: Readonly<Record<string, RemoteObjectRef['kind']>> = {
  [OPAQUE_OBJECT_FOLDERS.bootstrap]: 'bootstrap',
  [OPAQUE_OBJECT_FOLDERS.checkpoint]: 'checkpoint',
  [OPAQUE_OBJECT_FOLDERS.op_batch]: 'op_batch',
  [OPAQUE_OBJECT_FOLDERS.head]: 'head',
  [OPAQUE_OBJECT_FOLDERS.ack]: 'ack'
}

export function normalizeS3Prefix(rawPrefix?: string): string {
  if (!rawPrefix) return ''
  const cleaned = rawPrefix.trim().replace(/^\/+|\/+$/g, '')
  if (!cleaned) return ''
  if (cleaned.includes('..')) {
    throw new SyncTransportError('POLICY_VIOLATION', 'S3 prefix must not contain path traversal segments', {
      retryable: false
    })
  }
  return `${cleaned}/`
}

const PREDEFINED_XML_ENTITIES: Readonly<Record<string, string>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, string>, {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'"
  })
)

function isValidXml10CodePoint(cp: number): boolean {
  return (
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  )
}

/**
 * Strictly decodes XML 1.0 text/attribute content, rejecting any bare `&`,
 * undeclared named entity (e.g. `&bad;`), or invalid character reference (P1-3).
 */
function decodeStrictXmlEntities(raw: string): string | null {
  if (!raw.includes('&')) return raw
  let out = ''
  let i = 0
  while (i < raw.length) {
    const amp = raw.indexOf('&', i)
    if (amp < 0) {
      out += raw.slice(i)
      break
    }
    out += raw.slice(i, amp)
    const semi = raw.indexOf(';', amp + 1)
    if (semi < 0) return null
    const ref = raw.slice(amp + 1, semi)
    if (!ref) return null
    if (ref.startsWith('#x')) {
      const hex = ref.slice(2)
      if (!/^[0-9a-fA-F]+$/.test(hex)) return null
      const cp = Number.parseInt(hex, 16)
      if (!Number.isFinite(cp) || !isValidXml10CodePoint(cp)) return null
      out += String.fromCodePoint(cp)
    } else if (ref.startsWith('#')) {
      const dec = ref.slice(1)
      if (!/^\d+$/.test(dec)) return null
      const cp = Number.parseInt(dec, 10)
      if (!Number.isFinite(cp) || !isValidXml10CodePoint(cp)) return null
      out += String.fromCodePoint(cp)
    } else {
      if (!Object.hasOwn(PREDEFINED_XML_ENTITIES, ref)) return null
      out += PREDEFINED_XML_ENTITIES[ref]
    }
    i = semi + 1
  }
  return out
}

function hasXmlElementCode(node: ParsedXmlElement, expectedCodeLower: string): boolean {
  if (node.localName.toLowerCase() === 'code' && node.text.trim().toLowerCase() === expectedCodeLower) {
    return true
  }
  for (const child of node.children) {
    if (hasXmlElementCode(child, expectedCodeLower)) return true
  }
  return false
}

function isNoSuchBucket404Body(body: string): boolean {
  if (!body.trim()) return false
  const root = parseStrictXmlDocument(body)
  if (!root) return false
  return hasXmlElementCode(root, 'nosuchbucket')
}

interface ParsedXmlElement {
  name: string
  localName: string
  text: string
  children: ParsedXmlElement[]
}

function localXmlName(tagName: string): string {
  const colonIdx = tagName.indexOf(':')
  return colonIdx >= 0 ? tagName.slice(colonIdx + 1) : tagName
}

function parseStrictXmlDocument(rawXml: string): ParsedXmlElement | null {
  let xml = rawXml
  if (xml.startsWith('\uFEFF')) {
    xml = xml.slice(1)
  }
  const len = xml.length
  let pos = 0

  const skipWs = (): void => {
    while (pos < len && (xml[pos] === ' ' || xml[pos] === '\t' || xml[pos] === '\r' || xml[pos] === '\n')) {
      pos += 1
    }
  }

  const readName = (): string | null => {
    const start = pos
    if (pos >= len || !/[A-Za-z_]/.test(xml[pos])) return null
    pos += 1
    while (pos < len && /[A-Za-z0-9_.:-]/.test(xml[pos])) {
      pos += 1
    }
    return xml.slice(start, pos)
  }

  skipWs()
  if (xml.startsWith('<?xml', pos)) {
    const endDecl = xml.indexOf('?>', pos + 5)
    if (endDecl < 0) return null
    pos = endDecl + 2
  }

  const stack: Array<{ name: string; localName: string; textParts: string[]; children: ParsedXmlElement[] }> = []
  let root: ParsedXmlElement | null = null

  while (pos < len) {
    if (xml[pos] === '<') {
      if (xml.startsWith('<!--', pos)) {
        const endComment = xml.indexOf('-->', pos + 4)
        if (endComment < 0) return null
        if (xml.slice(pos + 4, endComment).includes('--')) return null
        pos = endComment + 3
        continue
      }
      if (xml.startsWith('<![CDATA[', pos)) {
        if (stack.length === 0) return null
        const endCdata = xml.indexOf(']]>', pos + 9)
        if (endCdata < 0) return null
        stack[stack.length - 1].textParts.push(xml.slice(pos + 9, endCdata))
        pos = endCdata + 3
        continue
      }
      if (xml.startsWith('<!', pos) || xml.startsWith('<?', pos)) {
        // Reject DOCTYPE / ENTITY declarations and unexpected processing instructions
        return null
      }
      if (xml.startsWith('</', pos)) {
        pos += 2
        const closeName = readName()
        if (!closeName) return null
        skipWs()
        if (pos >= len || xml[pos] !== '>') return null
        pos += 1
        const top = stack.pop()
        if (!top || top.name !== closeName) return null
        const finished: ParsedXmlElement = {
          name: top.name,
          localName: top.localName,
          text: top.textParts.join(''),
          children: top.children
        }
        if (stack.length === 0) {
          root = finished
        } else {
          stack[stack.length - 1].children.push(finished)
        }
        continue
      }

      // Opening or self-closing tag
      if (stack.length === 0 && root !== null) {
        return null
      }
      pos += 1
      const openName = readName()
      if (!openName) return null
      let selfClosing = false
      const seenAttrs = new Set<string>()
      while (pos < len) {
        const beforeWs = pos
        skipWs()
        if (pos >= len) return null
        if (xml.startsWith('/>', pos)) {
          selfClosing = true
          pos += 2
          break
        }
        if (xml[pos] === '>') {
          pos += 1
          break
        }
        if (pos === beforeWs) return null
        const attrName = readName()
        if (!attrName || seenAttrs.has(attrName)) return null
        seenAttrs.add(attrName)
        skipWs()
        if (pos >= len || xml[pos] !== '=') return null
        pos += 1
        skipWs()
        if (pos >= len || (xml[pos] !== '"' && xml[pos] !== "'")) return null
        const quote = xml[pos]
        pos += 1
        const valEnd = xml.indexOf(quote, pos)
        if (valEnd < 0) return null
        const attrRaw = xml.slice(pos, valEnd)
        if (attrRaw.includes('<') || decodeStrictXmlEntities(attrRaw) === null) return null
        pos = valEnd + 1
      }
      if (!selfClosing) {
        stack.push({
          name: openName,
          localName: localXmlName(openName),
          textParts: [],
          children: []
        })
      } else {
        const node: ParsedXmlElement = {
          name: openName,
          localName: localXmlName(openName),
          text: '',
          children: []
        }
        if (stack.length === 0) {
          root = node
        } else {
          stack[stack.length - 1].children.push(node)
        }
      }
      continue
    }

    const nextLt = xml.indexOf('<', pos)
    const rawText = nextLt < 0 ? xml.slice(pos) : xml.slice(pos, nextLt)
    pos = nextLt < 0 ? len : nextLt
    if (rawText.includes(']]>')) return null
    if (stack.length === 0) {
      if (rawText.trim().length > 0) return null
    } else {
      const decodedText = decodeStrictXmlEntities(rawText)
      if (decodedText === null) return null
      stack[stack.length - 1].textParts.push(decodedText)
    }
  }

  if (stack.length !== 0 || root === null) return null
  return root
}

export function parseListObjectsV2Xml(xml: string): {
  contents: Array<{ key: string; etag: string | null; sizeBytes: number | null }>
  isTruncated: boolean
  hasIsTruncated: boolean
  validXml: boolean
  nextContinuationToken: string | null
} {
  const invalid = {
    contents: [],
    isTruncated: false,
    hasIsTruncated: false,
    validXml: false,
    nextContinuationToken: null
  }
  const root = parseStrictXmlDocument(xml)
  if (!root || root.localName !== 'ListBucketResult') {
    return invalid
  }

  const truncNodes = root.children.filter((c) => c.localName === 'IsTruncated')
  if (truncNodes.length !== 1) {
    return { ...invalid, validXml: true, hasIsTruncated: false }
  }
  const truncVal = truncNodes[0].text.trim().toLowerCase()
  if (truncVal !== 'true' && truncVal !== 'false') {
    return invalid
  }

  const tokenNodes = root.children.filter((c) => c.localName === 'NextContinuationToken')
  if (tokenNodes.length > 1) {
    return invalid
  }
  const nextContinuationToken =
    tokenNodes.length === 1 ? tokenNodes[0].text.trim() || null : null

  const contents: Array<{ key: string; etag: string | null; sizeBytes: number | null }> = []
  for (const child of root.children) {
    if (child.localName !== 'Contents') continue
    const keyNode = child.children.find((c) => c.localName === 'Key')
    const key = keyNode?.text.trim() ?? ''
    if (!key) return invalid
    const etagNode = child.children.find((c) => c.localName === 'ETag')
    const sizeNode = child.children.find((c) => c.localName === 'Size')
    let sizeBytes: number | null = null
    if (sizeNode) {
      const sizeStr = sizeNode.text.trim()
      if (!/^\d+$/.test(sizeStr)) return invalid
      sizeBytes = Number.parseInt(sizeStr, 10)
    }
    contents.push({
      key,
      etag: etagNode ? etagNode.text.trim().replace(/^"|"$/g, '') : null,
      sizeBytes
    })
  }

  return {
    contents,
    isTruncated: truncVal === 'true',
    hasIsTruncated: true,
    validXml: true,
    nextContinuationToken
  }
}

function assertSafeObjectName(name: string): void {
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..') || !name.endsWith('.bin')) {
    throw new SyncTransportError('POLICY_VIOLATION', `Invalid opaque sync object filename: ${name}`, {
      retryable: false
    })
  }
}

function mapS3HttpError(status: number, operation: string): SyncTransportError {
  if (status === 401 || status === 403) {
    return new SyncTransportError('AUTH_REVOKED', `S3 ${operation} rejected (HTTP ${status})`, {
      httpStatus: status,
      retryable: false
    })
  }
  if (status === 404) {
    return new SyncTransportError('NOT_FOUND', `S3 ${operation} not found (HTTP 404)`, {
      httpStatus: 404,
      retryable: false
    })
  }
  if (status === 412) {
    return new SyncTransportError('CONFLICT_412', `S3 ${operation} precondition failed (HTTP 412)`, {
      httpStatus: 412,
      retryable: false
    })
  }
  if (status === 429) {
    return new SyncTransportError('RATE_LIMITED', `S3 ${operation} rate limited (HTTP 429)`, {
      httpStatus: 429,
      retryable: true
    })
  }
  if (status >= 500) {
    return new SyncTransportError('SERVER_ERROR', `S3 ${operation} server error (HTTP ${status})`, {
      httpStatus: status,
      retryable: true
    })
  }
  return new SyncTransportError('NETWORK_ERROR', `S3 ${operation} failed (HTTP ${status})`, {
    httpStatus: status,
    retryable: false
  })
}

export class S3CompatibleTransport implements SyncTransport, PrunableSyncTransport {
  public readonly id = 's3_compatible' as const
  public readonly policy = 'S3CompatiblePolicy' as const
  public readonly capabilities: SyncTransportCapabilities = {
    supportsIncrementalChangeFeed: false,
    supportsResumableUpload: false,
    supportsDirectBidirectionalHttp: false,
    supportsConditionalWrite: false,
    maxBatchBytes: 256 * 1024
  }

  public readonly opaqueVaultId: string
  public readonly vaultPrefix: string
  private readonly endpointUrl: string
  private readonly region: string
  private readonly bucket: string
  private readonly addressingStyle: S3AddressingStyle
  private readonly accessKeyId: string
  private readonly secretAccessKey: string
  private readonly fetchFn: PolicyFetchFn
  private readonly nowProvider: () => Date
  private readonly sleepFn: (ms: number) => Promise<void>
  private readonly maxRetries: number
  private readonly baseRetryDelayMs: number
  private readonly requestTimeoutMs: number
  private readonly maxListPages: number

  constructor(options: S3CompatibleTransportOptions) {
    const validated = assertPolicyOutboundUrl('S3CompatiblePolicy', options.endpointUrl)
    const cleanBasePath = validated.pathname.replace(/\/+$/, '')
    this.endpointUrl = cleanBasePath ? `${validated.origin}${cleanBasePath}` : validated.origin
    this.region = options.region.trim() || 'auto'
    this.bucket = options.bucket.trim()
    this.addressingStyle = options.addressingStyle
    if (!validateS3BucketName(this.bucket, this.addressingStyle)) {
      throw new SyncTransportError('POLICY_VIOLATION', 'Invalid S3 bucket name', {
        retryable: false
      })
    }
    if (!options.accessKeyId.trim() || !options.secretAccessKey) {
      throw new SyncTransportError('AUTH_REQUIRED', 'S3 accessKeyId and secretAccessKey are required', {
        retryable: false
      })
    }
    this.accessKeyId = options.accessKeyId.trim()
    this.secretAccessKey = options.secretAccessKey
    this.opaqueVaultId = computeOpaqueVaultId(options.ledgerId, 'gildstep-s3-vault')
    const normalizedPrefix = normalizeS3Prefix(options.prefix)
    this.vaultPrefix = `${normalizedPrefix}${this.opaqueVaultId}/`
    this.requestTimeoutMs = Math.max(
      250,
      Math.min(120_000, options.requestTimeoutMs ?? DEFAULT_S3_REQUEST_TIMEOUT_MS)
    )
    this.maxListPages = Math.max(1, Math.min(1000, options.maxListPages ?? DEFAULT_S3_MAX_LIST_PAGES))
    this.fetchFn = createPolicyScopedFetch('S3CompatiblePolicy', options.fetchFn, {
      defaultTimeoutMs: this.requestTimeoutMs
    })
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.sleepFn =
      options.sleepFn ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.maxRetries = Math.max(0, Math.min(5, options.maxRetries ?? 3))
    this.baseRetryDelayMs = Math.max(1, Math.min(2000, options.baseRetryDelayMs ?? 150))
  }

  public get deliveryScope(): string {
    const scopeKey = `${this.endpointUrl}|${this.bucket}|${this.region}|${this.addressingStyle}|${this.vaultPrefix}`
    return `s3:${crypto.createHash('sha256').update(scopeKey, 'utf8').digest('hex')}`
  }

  private async signedRequest(params: {
    method: 'GET' | 'PUT' | 'DELETE' | 'HEAD'
    objectKey: string
    queryParams?: ReadonlyArray<readonly [string, string]>
    body?: Uint8Array
    contentType?: string
  }): Promise<Response> {
    let lastResp!: Response
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const signed = signAwsSigV4Request({
        addressingStyle: this.addressingStyle,
        method: params.method,
        endpointUrl: this.endpointUrl,
        bucket: this.bucket,
        objectKey: params.objectKey,
        queryParams: params.queryParams,
        region: this.region,
        service: 's3',
        accessKeyId: this.accessKeyId,
        secretAccessKey: this.secretAccessKey,
        amzDate: formatAmzDate(this.nowProvider()),
        payloadMode: 'SHA256',
        payloadBytes: params.body,
        extraHeaders: params.contentType ? { 'Content-Type': params.contentType } : undefined
      })

      let resp: Response
      try {
        resp = await this.fetchFn(signed.requestUrl, {
          method: params.method,
          headers: signed.headers,
          body: params.body ? Buffer.from(params.body) : undefined,
          signal: AbortSignal.timeout(this.requestTimeoutMs)
        })
      } catch (err) {
        if (err instanceof SyncTransportError) throw err
        if (attempt < this.maxRetries) {
          const delayMs = Math.min(2000, this.baseRetryDelayMs * 2 ** attempt)
          await this.sleepFn(delayMs)
          continue
        }
        throw new SyncTransportError(
          'NETWORK_ERROR',
          `S3 ${params.method} request failed or timed out`,
          { retryable: true, cause: err }
        )
      }
      lastResp = resp
      if ((resp.status === 429 || resp.status >= 500) && attempt < this.maxRetries) {
        const delayMs = Math.min(2000, this.baseRetryDelayMs * 2 ** attempt)
        await this.sleepFn(delayMs)
        continue
      }
      return resp
    }
    return lastResp
  }

  public async connect(): Promise<void> {
    const resp = await this.signedRequest({
      method: 'GET',
      objectKey: '',
      queryParams: [
        ['list-type', '2'],
        ['max-keys', '1'],
        ['prefix', this.vaultPrefix]
      ]
    })
    if (resp.status === 404) {
      const body = await resp.text().catch(() => '')
      // Unified first-sync empty-prefix 404 compatibility (matches Android S3CompatibleSyncClient);
      // explicit NoSuchBucket 404 still fails cleanly as NOT_FOUND.
      if (!isNoSuchBucket404Body(body)) {
        return
      }
    }
    if (!resp.ok) {
      throw mapS3HttpError(resp.status, 'connect')
    }
  }

  public async disconnect(): Promise<void> {
    // Stateless HTTPS transport
  }

  public async discoverChanges(_cursor: TransportCursor): Promise<DiscoveredChanges> {
    const refs: RemoteObjectRef[] = []
    const seenTokens = new Set<string>()
    let continuationToken: string | null = null
    let pages = 0
    let listingTruncated = false

    while (true) {
      pages += 1
      const query: Array<[string, string]> = [
        ['list-type', '2'],
        ['max-keys', '500'],
        ['prefix', this.vaultPrefix]
      ]
      if (continuationToken) {
        query.push(['continuation-token', continuationToken])
      }
      const resp = await this.signedRequest({
        method: 'GET',
        objectKey: '',
        queryParams: query
      })
      if (resp.status === 404 && pages === 1) {
        const body = await resp.text().catch(() => '')
        // Unified first-sync empty-prefix 404 compatibility on page 1 (matches Android);
        // explicit NoSuchBucket and continuation-page (pages > 1) 404 always fail closed.
        if (!isNoSuchBucket404Body(body)) {
          return {
            refs: [],
            nextChangeToken: null,
            fullRescanPerformed: true,
            listingTruncated: false
          }
        }
      }
      if (!resp.ok) {
        throw mapS3HttpError(resp.status, 'discoverChanges')
      }
      const xml = await resp.text()
      const parsed = parseListObjectsV2Xml(xml)
      // P1-08: Empty body, malformed/truncated XML, or missing explicit <IsTruncated> MUST fail closed
      // so SyncCoordinator NEVER treats a corrupted page as a full rescan or triggers pruning.
      if (!parsed.validXml || !parsed.hasIsTruncated) {
        listingTruncated = true
        break
      }
      for (const item of parsed.contents) {
        if (!item.key.startsWith(this.vaultPrefix)) continue
        const rel = item.key.slice(this.vaultPrefix.length)
        const parts = rel.split('/')
        if (parts.length !== 2) continue
        const [folder, fileName] = parts
        const kind = FOLDER_TO_KIND[folder]
        if (!kind || !fileName.endsWith('.bin')) continue
        refs.push({
          kind,
          objectId: `${folder}/${fileName}`,
          etag: item.etag,
          sizeBytes: item.sizeBytes ?? undefined
        })
      }

      if (!parsed.isTruncated) {
        break
      }

      const nextToken = parsed.nextContinuationToken?.trim() ?? ''
      if (!nextToken || seenTokens.has(nextToken) || pages >= this.maxListPages) {
        // Fail-closed: remote listing is incomplete (page cap hit or missing/repeated continuation token).
        listingTruncated = true
        break
      }
      seenTokens.add(nextToken)
      continuationToken = nextToken
    }

    refs.sort((a, b) => a.objectId.localeCompare(b.objectId))
    if (listingTruncated) {
      return {
        refs,
        nextChangeToken: null,
        fullRescanPerformed: false,
        listingTruncated: true
      }
    }

    const nextChangeToken = crypto
      .createHash('sha256')
      .update(refs.map((r) => `${r.objectId}:${r.etag ?? ''}`).join('|'), 'utf8')
      .digest('hex')
      .slice(0, 24)

    return {
      refs,
      nextChangeToken,
      fullRescanPerformed: true,
      listingTruncated: false
    }
  }

  public async upload(objects: readonly EncryptedSyncObject[]): Promise<UploadReceipt[]> {
    const receipts: UploadReceipt[] = []
    for (const obj of objects) {
      assertSafeObjectName(obj.objectName)
      const folder = OPAQUE_OBJECT_FOLDERS[obj.kind]
      const objectId = `${folder}/${obj.objectName}`
      const fullKey = `${this.vaultPrefix}${objectId}`
      const resp = await this.signedRequest({
        method: 'PUT',
        objectKey: fullKey,
        body: obj.bytes,
        contentType: 'application/octet-stream'
      })
      if (!resp.ok) {
        throw mapS3HttpError(resp.status, 'upload')
      }
      const etag = resp.headers?.get?.('etag')?.replace(/^"|"$/g, '') ?? null
      receipts.push({
        objectId,
        objectName: obj.objectName,
        packetSha256: obj.packetSha256,
        etag,
        alreadyExisted: false
      })
    }
    return receipts
  }

  public async download(refs: readonly RemoteObjectRef[]): Promise<DownloadedSyncObject[]> {
    const results: DownloadedSyncObject[] = []
    for (const ref of refs) {
      const fullKey = `${this.vaultPrefix}${ref.objectId}`
      const resp = await this.signedRequest({
        method: 'GET',
        objectKey: fullKey
      })
      if (resp.status === 404) continue
      if (!resp.ok) {
        throw mapS3HttpError(resp.status, 'download')
      }
      const bytes = new Uint8Array(await resp.arrayBuffer())
      const etag = resp.headers?.get?.('etag')?.replace(/^"|"$/g, '') ?? ref.etag ?? null
      results.push({ ref, bytes, etag })
    }
    return results
  }

  public async publishProgress(progress: EncryptedProgressHead): Promise<void> {
    const folder = OPAQUE_OBJECT_FOLDERS[progress.kind]
    const safeId = progress.deviceIdHash.replace(/[^a-fA-F0-9_-]/g, '')
    if (!safeId) {
      throw new SyncTransportError('POLICY_VIOLATION', 'Invalid deviceIdHash for S3 progress head', {
        retryable: false
      })
    }
    const fullKey = `${this.vaultPrefix}${folder}/${safeId}.bin`
    const resp = await this.signedRequest({
      method: 'PUT',
      objectKey: fullKey,
      body: progress.bytes,
      contentType: 'application/octet-stream'
    })
    if (!resp.ok) {
      throw mapS3HttpError(resp.status, 'publishProgress')
    }
  }

  public async deleteObjects(objectIds: readonly string[]): Promise<void> {
    for (const objectId of objectIds) {
      const fullKey = `${this.vaultPrefix}${objectId}`
      const resp = await this.signedRequest({
        method: 'DELETE',
        objectKey: fullKey
      })
      if (resp.status === 404) continue
      if (!resp.ok) {
        throw mapS3HttpError(resp.status, 'delete')
      }
    }
  }
}
