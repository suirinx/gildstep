// Pure zero-dependency AWS Signature Version 4 (AWS4-HMAC-SHA256) canonical request signer
// for S3-compatible encrypted object storage (Cloudflare R2, Aliyun OSS, Tencent COS, AWS S3, MinIO).
// Strictly matches docs/V1_4_CONTRACT.md Section E.2 & docs/test-vectors/s3-sigv4-v1.json.

import crypto from 'node:crypto'

export const EMPTY_PAYLOAD_SHA256 =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' as const

export type S3AddressingStyle = 'path' | 'virtual_host'
export type S3PayloadMode = 'SHA256' | 'UNSIGNED-PAYLOAD'

export interface AwsSigV4SignInput {
  addressingStyle: S3AddressingStyle
  method: 'GET' | 'PUT' | 'DELETE' | 'HEAD' | 'POST'
  endpointUrl: string
  bucket: string
  objectKey: string
  queryParams?: ReadonlyArray<readonly [string, string]>
  region: string
  service?: string
  accessKeyId: string
  secretAccessKey: string
  amzDate: string // YYYYMMDDTHHMMSSZ
  payloadMode?: S3PayloadMode
  payloadBytes?: Uint8Array
  extraHeaders?: Readonly<Record<string, string>>
}

export interface AwsSigV4SignedRequest {
  requestUrl: string
  hostHeader: string
  canonicalUri: string
  canonicalQueryString: string
  canonicalHeaders: string
  signedHeaders: string
  payloadHash: string
  canonicalRequest: string
  canonicalRequestSha256: string
  credentialScope: string
  stringToSign: string
  signingKeyHex: string
  signature: string
  authorizationHeader: string
  headers: Record<string, string>
}

/**
 * Strict RFC 3986 percent-encoding:
 * Unencoded ONLY: A-Z a-z 0-9 - _ . ~
 * Every other UTF-8 byte encoded as UPPERCASE %XX (never '+' for spaces).
 */
export function rfc3986Encode(input: string): string {
  const bytes = Buffer.from(input, 'utf8')
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]
    const isUnreserved =
      (b >= 0x41 && b <= 0x5a) || // A-Z
      (b >= 0x61 && b <= 0x7a) || // a-z
      (b >= 0x30 && b <= 0x39) || // 0-9
      b === 0x2d || // -
      b === 0x5f || // _
      b === 0x2e || // .
      b === 0x7e // ~
    if (isUnreserved) {
      out += String.fromCharCode(b)
    } else {
      out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`
    }
  }
  return out
}

export function buildCanonicalUri(rawPath: string): string {
  if (!rawPath || rawPath === '/') return '/'
  const normalized = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
  const segments = normalized.split('/')
  return segments.map((seg) => rfc3986Encode(seg)).join('/')
}

function compareAscii(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

export function buildCanonicalQueryString(
  queryParams: ReadonlyArray<readonly [string, string]> | undefined
): string {
  if (!queryParams || queryParams.length === 0) return ''
  const encoded = queryParams.map(([k, v]) => ({
    k: rfc3986Encode(k),
    v: rfc3986Encode(v)
  }))
  encoded.sort((a, b) => compareAscii(a.k, b.k) || compareAscii(a.v, b.v))
  return encoded.map((p) => `${p.k}=${p.v}`).join('&')
}

function sha256Hex(data: string | Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest()
}

export function formatAmzDate(date: Date): string {
  const yyyy = String(date.getUTCFullYear()).padStart(4, '0')
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(date.getUTCDate()).padStart(2, '0')
  const hh = String(date.getUTCHours()).padStart(2, '0')
  const mi = String(date.getUTCMinutes()).padStart(2, '0')
  const ss = String(date.getUTCSeconds()).padStart(2, '0')
  return `${yyyy}${mm}${dd}T${hh}${mi}${ss}Z`
}

export function validateS3BucketName(bucket: string, addressingStyle: S3AddressingStyle): boolean {
  if (typeof bucket !== 'string') return false
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) return false
  if (bucket.includes('..') || bucket.includes('/')) return false
  if (addressingStyle === 'virtual_host' && /^\d+\.\d+\.\d+\.\d+$/.test(bucket)) {
    return false
  }
  return true
}

export function signAwsSigV4Request(input: AwsSigV4SignInput): AwsSigV4SignedRequest {
  const parsed = new URL(input.endpointUrl)
  const protocol = parsed.protocol.toLowerCase()
  const baseHost = parsed.hostname.toLowerCase()
  const defaultPort = protocol === 'https:' ? '443' : '80'
  const portSuffix = parsed.port && parsed.port !== defaultPort ? `:${parsed.port}` : ''

  const rawBasePath = parsed.pathname.replace(/^\/+|\/+$/g, '')
  const basePath = rawBasePath
    ? rawBasePath
        .split('/')
        .map((seg) => {
          try {
            return decodeURIComponent(seg)
          } catch {
            return seg
          }
        })
        .join('/')
    : ''
  const cleanKey = input.objectKey.replace(/^\/+/, '')
  let hostHeader: string
  let rawPath: string
  if (input.addressingStyle === 'virtual_host') {
    hostHeader = `${input.bucket}.${baseHost}${portSuffix}`
    const joined = [basePath, cleanKey].filter((seg) => seg.length > 0).join('/')
    rawPath = joined.length > 0 ? `/${joined}` : '/'
  } else {
    hostHeader = `${baseHost}${portSuffix}`
    const joined = [basePath, input.bucket, cleanKey].filter((seg) => seg.length > 0).join('/')
    rawPath = joined.length > 0 ? `/${joined}` : '/'
  }

  const canonicalUri = buildCanonicalUri(rawPath)
  const canonicalQueryString = buildCanonicalQueryString(input.queryParams)
  const requestUrl = `${protocol}//${hostHeader}${canonicalUri}${
    canonicalQueryString ? `?${canonicalQueryString}` : ''
  }`

  const payloadMode = input.payloadMode ?? 'SHA256'
  const payloadHash =
    payloadMode === 'UNSIGNED-PAYLOAD'
      ? 'UNSIGNED-PAYLOAD'
      : input.payloadBytes && input.payloadBytes.byteLength > 0
        ? sha256Hex(input.payloadBytes)
        : EMPTY_PAYLOAD_SHA256

  const headerMap = new Map<string, string>()
  headerMap.set('host', hostHeader)
  headerMap.set('x-amz-content-sha256', payloadHash)
  headerMap.set('x-amz-date', input.amzDate)

  if (input.extraHeaders) {
    for (const [k, v] of Object.entries(input.extraHeaders)) {
      const lower = k.trim().toLowerCase()
      if (!lower) continue
      const normalizedVal = v.trim().replace(/[ \t]+/g, ' ')
      headerMap.set(lower, normalizedVal)
    }
  }

  const sortedHeaderNames = Array.from(headerMap.keys()).sort(compareAscii)
  const canonicalHeaders = sortedHeaderNames.map((k) => `${k}:${headerMap.get(k)!}\n`).join('')
  const signedHeaders = sortedHeaderNames.join(';')

  const method = input.method.toUpperCase()
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join('\n')

  const canonicalRequestSha256 = sha256Hex(canonicalRequest)
  const dateStamp = input.amzDate.slice(0, 8)
  const service = input.service ?? 's3'
  const credentialScope = `${dateStamp}/${input.region}/${service}/aws4_request`

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    input.amzDate,
    credentialScope,
    canonicalRequestSha256
  ].join('\n')

  const kDate = hmacSha256(`AWS4${input.secretAccessKey}`, dateStamp)
  const kRegion = hmacSha256(kDate, input.region)
  const kService = hmacSha256(kRegion, service)
  const kSigning = hmacSha256(kService, 'aws4_request')
  const signingKeyHex = kSigning.toString('hex')
  const signature = hmacSha256(kSigning, stringToSign).toString('hex')

  const authorizationHeader = `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

  const headers: Record<string, string> = {}
  for (const k of sortedHeaderNames) {
    if (k === 'host') continue
    headers[k] = headerMap.get(k)!
  }
  headers['authorization'] = authorizationHeader

  return {
    requestUrl,
    hostHeader,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
    canonicalRequest,
    canonicalRequestSha256,
    credentialScope,
    stringToSign,
    signingKeyHex,
    signature,
    authorizationHeader,
    headers
  }
}
