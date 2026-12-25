// Zero-Amount Redacted Webhook Push & Post-Market Auto-Review Service for Gildstep v1.9.0.
//
// Security & Privacy Redlines:
// 1. Strictly OFF by default (`enabled: false`, `autoPostMarketReview: false`).
// 2. Strict HTTPS allowlist for official webhook hosts ONLY:
//    `open.feishu.cn`, `qyapi.weixin.qq.com`, `api.telegram.org`, `discord.com`, `hooks.slack.com`.
//    NO arbitrary URLs, NO HTTP, NO embedded credentials, NO custom ports, NO HTTP redirects.
// 3. Hard Privacy Sanitizer (`sanitizeWebhookPayload`) rejects any input containing raw monetary
//    or account/quantity fields, strips currency symbols/amounts/account names, and asserts zero
//    monetary leakage before a single byte leaves the machine.
// 4. Webhook URL / token is persisted encrypted via Electron `safeStorage` (NEVER plaintext on disk).

import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import {
  REDACTED_WEBHOOK_PROVIDERS,
  type RedactedWebhookBriefInput,
  type RedactedWebhookConfigRecord,
  type RedactedWebhookProvider,
  type RedactedWebhookSendResult,
  type SanitizedRedactedWebhookPayload,
  type UpdateRedactedWebhookConfigInput
} from '../../../shared/types/domain'
import {
  isSafeStorageAvailableSync,
  safeStorageDecryptSync,
  safeStorageEncryptSync,
  type SafeStorageLike
} from '../ocr/ocrService'

export const REDACTED_WEBHOOK_CONFIG_FILE_NAME = 'redacted-webhook-config.json' as const
export const REDACTED_WEBHOOK_TIMEOUT_MS = 10_000
export const REDACTED_WEBHOOK_MAX_RESPONSE_BYTES = 64 * 1024

export const REDACTED_WEBHOOK_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'open.feishu.cn',
  'qyapi.weixin.qq.com',
  'api.telegram.org',
  'discord.com',
  'hooks.slack.com'
])

const HOST_TO_PROVIDER: Readonly<Record<string, RedactedWebhookProvider>> = {
  'open.feishu.cn': 'feishu',
  'qyapi.weixin.qq.com': 'wecom',
  'api.telegram.org': 'telegram',
  'discord.com': 'discord',
  'hooks.slack.com': 'slack'
}

export type RedactedWebhookErrorCode =
  | 'VALIDATION_ERROR'
  | 'SSRF_BLOCKED'
  | 'PRIVACY_LEAK_REJECTED'
  | 'SAFE_STORAGE_UNAVAILABLE'
  | 'WEBHOOK_NOT_CONFIGURED'
  | 'WEBHOOK_DISABLED'
  | 'HTTP_ERROR'
  | 'NETWORK_ERROR'

export class RedactedWebhookError extends Error {
  public readonly code: RedactedWebhookErrorCode

  constructor(code: RedactedWebhookErrorCode, message: string, cause?: unknown) {
    super(message)
    this.name = 'RedactedWebhookError'
    this.code = code
    if (cause !== undefined) {
      ;(this as { cause?: unknown }).cause = cause
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Strict HTTPS Allowlist Validation
// ---------------------------------------------------------------------------

export function validateAllowedWebhookUrl(rawUrl: string): {
  url: URL
  host: string
  inferredProvider: RedactedWebhookProvider
} {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!trimmed || trimmed.length > 2048) {
    throw new RedactedWebhookError('VALIDATION_ERROR', 'Webhook URL is required and must be <= 2048 chars')
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (err) {
    throw new RedactedWebhookError('SSRF_BLOCKED', 'Malformed webhook URL', err)
  }

  if (parsed.protocol !== 'https:') {
    throw new RedactedWebhookError(
      'SSRF_BLOCKED',
      `Webhook URL must strictly use HTTPS (received "${parsed.protocol}")`
    )
  }

  if (parsed.username || parsed.password) {
    throw new RedactedWebhookError('SSRF_BLOCKED', 'Webhook URL must not include embedded credentials')
  }

  if (parsed.port && parsed.port !== '443') {
    throw new RedactedWebhookError('SSRF_BLOCKED', `Non-standard webhook port "${parsed.port}" is blocked`)
  }

  const host = parsed.hostname.toLowerCase()
  if (!REDACTED_WEBHOOK_ALLOWED_HOSTS.has(host)) {
    throw new RedactedWebhookError(
      'SSRF_BLOCKED',
      `Webhook host "${parsed.hostname}" is not in the strict official allowlist (${Array.from(REDACTED_WEBHOOK_ALLOWED_HOSTS).join(', ')})`
    )
  }

  if (!parsed.pathname || parsed.pathname === '/') {
    throw new RedactedWebhookError('VALIDATION_ERROR', 'Webhook URL must include a valid webhook path')
  }

  return {
    url: parsed,
    host,
    inferredProvider: HOST_TO_PROVIDER[host]
  }
}

export function maskWebhookEndpoint(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    const pathPart = parsed.pathname
    const tail = pathPart.length > 6 ? pathPart.slice(-4) : '****'
    return `https://${parsed.hostname.toLowerCase()}/…${tail}`
  } catch {
    return 'https://***'
  }
}

// ---------------------------------------------------------------------------
// 2. Hard Privacy Sanitizer & Fail-Closed Monetary Leak Guard
// ---------------------------------------------------------------------------

const FORBIDDEN_RAW_MONETARY_FIELD_PATTERNS: readonly RegExp[] = [
  /amount/i,
  /minor$/i,
  /networth/i,
  /net_worth/i,
  /marketvalue/i,
  /market_value/i,
  /costbasis/i,
  /cost_basis/i,
  /balance/i,
  /cashavailable/i,
  /cash_available/i,
  /quantity/i,
  /shares?/i,
  /account(?:name|id|label|number)/i,
  /pnl/i,
  /profit/i,
  /salary/i,
  /price(?:scaled)?$/i,
  /fee/i,
  /tax/i
]

const CURRENCY_SYMBOL_RE = /(?:HK\$|US\$|JP¥|S\$|[¥￥$€£₩])/g
const CURRENCY_AMOUNT_RE =
  /(?:[+-]?\s*(?:HK\$|US\$|JP¥|S\$|[¥￥$€£₩])\s*[+-]?\s*\d[\d,]*(?:\.\d+)?(?:\s*[万亿千百kKmMwW])?|[+-]?\s*\b(?:CNY|RMB|USD|HKD|EUR|JPY|GBP|SGD|KRW)\s*[+-]?\s*\d[\d,]*(?:\.\d+)?(?:\s*[万亿千百kKmMwW])?|[+-]?\s*\b\d[\d,]*(?:\.\d+)?\s*(?:[万亿千百]\s*)?(?:人民币|美元|美金|港币|港元|欧元|日元|英镑|新币|韩元|元|块|CNY|RMB|USD|HKD|EUR|JPY|GBP|SGD|KRW)\b|[+-]?\s*\d[\d,]*(?:\.\d+)?\s*(?:万元|亿元|千元|元|块|美元|美金|港币|港元|人民币|股|份|手|枚)|[+-]?\s*\b\d[\d,]*(?:\.\d+)?\s*(?:shares?|units?|coins?|lots?)\b)/gi
const PRIVACY_CANARY_RE = /(?:8\s*,?\s*362\s*,?\s*517|83\s*,?\s*625\.17|836\s*,?\s*251\.7)/
const SUSPICIOUS_RAW_AMOUNT_RE =
  /(?:(?<!\d)\d{1,3}(?:,\d{3})+(?:\.\d+)?(?!\d)|(?:总资产|净资产|净值|市值|余额|持仓金额|持仓市值|盈亏|成本|资金|可投现金|现金|收益|资产|net\s*worth|market\s*value|balance|equity|cash|pnl|profit|loss|cost\s*basis|total\s*assets?)\s*[:：=]?\s*[+-]?\d[\d,]*(?:\.\d+)?(?!\s*%)|(?<!\d)\d{7,}(?:\.\d+)?(?!\d))/i
const RESIDUAL_LEAK_RE =
  /(?:HK\$|US\$|JP¥|S\$|[¥￥$€£₩]|\b(?:CNY|RMB|USD|HKD|EUR|JPY|GBP|SGD|KRW)\s*[+-]?\s*\d|[+-]?\s*\d[\d,]*(?:\.\d+)?\s*(?:CNY|RMB|USD|HKD|EUR|JPY|GBP|SGD|KRW|元|块|万|亿|美元|美金|港币|港元|人民币|股|份|手|shares?|units?|coins?))/i
const SAFE_TICKER_RE = /^(?:[A-Z][A-Z0-9._-]{0,19}|\d{4,6}(?:\.[A-Z]{1,3})?)$/
const SAFE_TAG_RE = /^[A-Za-z0-9_\u4e00-\u9fa5 -]{1,24}$/

function findForbiddenRawFields(value: unknown, prefix = ''): string[] {
  const hits: string[] = []
  if (!value || typeof value !== 'object') return hits
  if (Array.isArray(value)) {
    value.forEach((item, idx) => {
      hits.push(...findForbiddenRawFields(item, `${prefix}[${idx}]`))
    })
    return hits
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const pathKey = prefix ? `${prefix}.${k}` : k
    if (FORBIDDEN_RAW_MONETARY_FIELD_PATTERNS.some((re) => re.test(k)) && v !== undefined && v !== null) {
      hits.push(pathKey)
    }
    if (v && typeof v === 'object') {
      hits.push(...findForbiddenRawFields(v, pathKey))
    }
  }
  return hits
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function scrubSensitiveText(
  raw: string,
  forbiddenAccountNames: readonly string[],
  maxLen: number
): string {
  let text = raw.replace(/[\r\n\t]+/g, ' ').trim()

  // Strip known user account names first (longest first to prevent partial remnants)
  const sortedAccounts = [...forbiddenAccountNames]
    .map((n) => n.trim())
    .filter((n) => n.length >= 2)
    .sort((a, b) => b.length - a.length)
  for (const accName of sortedAccounts) {
    text = text.replace(new RegExp(escapeRegExp(accName), 'gi'), '[REDACTED]')
  }

  // Strip currency amounts, share quantities, and bare currency symbols
  text = text.replace(CURRENCY_AMOUNT_RE, '[REDACTED]')
  text = text.replace(CURRENCY_SYMBOL_RE, '')
  text = text.replace(/\s+/g, ' ').trim()
  if (text.length > maxLen) {
    text = `${text.slice(0, maxLen - 1).trimEnd()}…`
  }
  return text
}

function assertZeroMonetaryLeak(
  textToCheck: string,
  forbiddenAccountNames: readonly string[]
): void {
  if (PRIVACY_CANARY_RE.test(textToCheck)) {
    throw new RedactedWebhookError(
      'PRIVACY_LEAK_REJECTED',
      'Redacted webhook payload rejected: privacy canary detected in outbound text'
    )
  }
  if (RESIDUAL_LEAK_RE.test(textToCheck) || SUSPICIOUS_RAW_AMOUNT_RE.test(textToCheck)) {
    throw new RedactedWebhookError(
      'PRIVACY_LEAK_REJECTED',
      'Redacted webhook payload rejected: residual currency, raw monetary amount, or share quantity detected'
    )
  }
  const lower = textToCheck.toLowerCase()
  for (const acc of forbiddenAccountNames) {
    const trimmed = acc.trim()
    if (trimmed.length >= 2 && lower.includes(trimmed.toLowerCase())) {
      throw new RedactedWebhookError(
        'PRIVACY_LEAK_REJECTED',
        'Redacted webhook payload rejected: account identifier detected in outbound text'
      )
    }
  }
}

export interface SanitizeWebhookOptions {
  forbiddenAccountNames?: readonly string[]
  /** When true (default), strictly rejects payloads carrying raw monetary/account fields on the input object. */
  rejectRawMonetaryFields?: boolean
  nowProvider?: () => Date
}

/**
 * Hard Privacy Sanitizer for outbound webhook briefs.
 * - Rejects any input object containing monetary, balance, quantity, PnL, or account fields.
 * - Strips currency symbols, amounts, quantities, and account names from text fields.
 * - Asserts zero residual monetary/quantity/account leaks before returning the clean payload.
 */
export function sanitizeWebhookPayload(
  input: RedactedWebhookBriefInput & Record<string, unknown>,
  options: SanitizeWebhookOptions = {}
): SanitizedRedactedWebhookPayload {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RedactedWebhookError('VALIDATION_ERROR', 'Webhook brief payload must be an object')
  }

  if (options.rejectRawMonetaryFields !== false) {
    const forbiddenFields = findForbiddenRawFields(input)
    if (forbiddenFields.length > 0) {
      throw new RedactedWebhookError(
        'PRIVACY_LEAK_REJECTED',
        `Rejected raw monetary/account fields in webhook payload: ${forbiddenFields.join(', ')}`
      )
    }
  }

  const forbiddenAccounts = options.forbiddenAccountNames ?? []
  const rawTitle = typeof input.title === 'string' ? input.title : ''
  const rawConclusion = typeof input.conclusion === 'string' ? input.conclusion : ''

  // Fail-closed immediately if bare privacy canary appears anywhere in raw input strings.
  const rawInputProbe = [
    rawTitle,
    rawConclusion,
    ...(Array.isArray(input.tickers) ? input.tickers.map(String) : []),
    ...(Array.isArray(input.marketTags) ? input.marketTags.map(String) : [])
  ].join(' ')
  if (PRIVACY_CANARY_RE.test(rawInputProbe)) {
    throw new RedactedWebhookError(
      'PRIVACY_LEAK_REJECTED',
      'Redacted webhook payload rejected: privacy canary detected in input'
    )
  }

  const title = scrubSensitiveText(rawTitle || 'Gildstep Research Brief', forbiddenAccounts, 120)
  const conclusion = scrubSensitiveText(
    rawConclusion || 'Summary unavailable.',
    forbiddenAccounts,
    280
  )
  assertZeroMonetaryLeak(`${title} ${conclusion}`, forbiddenAccounts)

  const asOfDate =
    typeof input.asOfDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.asOfDate.trim())
      ? input.asOfDate.trim()
      : (options.nowProvider ?? (() => new Date()))().toISOString().slice(0, 10)

  const tickers = Array.from(
    new Set(
      (Array.isArray(input.tickers) ? input.tickers : [])
        .map((t) => (typeof t === 'string' ? t.trim().toUpperCase() : ''))
        .filter((t) => SAFE_TICKER_RE.test(t))
    )
  ).slice(0, 10)

  const marketTags = Array.from(
    new Set(
      (Array.isArray(input.marketTags) ? input.marketTags : [])
        .map((t) => (typeof t === 'string' ? t.trim() : ''))
        .filter((t) => SAFE_TAG_RE.test(t) && !RESIDUAL_LEAK_RE.test(t))
    )
  ).slice(0, 6)

  const allowedDirections = new Set(['strong_buy', 'buy', 'watch', 'reduce', 'sell', 'neutral'])
  const rawDirection =
    typeof input.signalDirection === 'string' ? input.signalDirection.trim().toLowerCase() : 'neutral'
  const signalDirection = allowedDirections.has(rawDirection) ? rawDirection : 'neutral'

  const allowedConf = new Set(['high', 'medium', 'low'])
  const rawConf = typeof input.confidence === 'string' ? input.confidence.trim().toLowerCase() : 'medium'
  const confidence = allowedConf.has(rawConf) ? rawConf : 'medium'

  const sanitized: SanitizedRedactedWebhookPayload = {
    title,
    asOfDate,
    tickers,
    marketTags,
    signalDirection,
    confidence,
    conclusion
  }

  // Final fail-closed verification across the full sanitized payload
  assertZeroMonetaryLeak(
    [
      sanitized.title,
      sanitized.conclusion,
      sanitized.tickers.join(' '),
      sanitized.marketTags.join(' ')
    ].join(' | '),
    forbiddenAccounts
  )

  return sanitized
}

export function formatRedactedWebhookText(payload: SanitizedRedactedWebhookPayload): string {
  const lines = [
    `[Gildstep Zero-Amount Brief] ${payload.title}`,
    `Date: ${payload.asOfDate} | Signal: ${payload.signalDirection} | Confidence: ${payload.confidence}`
  ]
  if (payload.tickers.length > 0) {
    lines.push(`Tickers: ${payload.tickers.join(', ')}`)
  }
  if (payload.marketTags.length > 0) {
    lines.push(`Markets: ${payload.marketTags.join(', ')}`)
  }
  lines.push(`Summary: ${payload.conclusion}`)
  return lines.join('\n')
}

export function buildProviderWebhookBody(
  provider: RedactedWebhookProvider,
  payload: SanitizedRedactedWebhookPayload
): Record<string, unknown> {
  const text = formatRedactedWebhookText(payload)
  switch (provider) {
    case 'feishu':
      return { msg_type: 'text', content: { text } }
    case 'wecom':
      return { msgtype: 'text', text: { content: text } }
    case 'telegram':
      return { text }
    case 'discord':
      return { content: text }
    case 'slack':
    default:
      return { text }
  }
}

// ---------------------------------------------------------------------------
// 3. HTTPS Transport (No Redirects, Strict Allowlist Re-Check)
// ---------------------------------------------------------------------------

export type WebhookHttpPostFn = (args: {
  url: URL
  bodyJson: string
  timeoutMs: number
}) => Promise<{ statusCode: number; body: string }>

export function defaultWebhookHttpsPost(args: {
  url: URL
  bodyJson: string
  timeoutMs: number
}): Promise<{ statusCode: number; body: string }> {
  // Re-verify allowlist strictly at transport boundary
  validateAllowedWebhookUrl(args.url.toString())

  return new Promise((resolve, reject) => {
    const bodyBuf = Buffer.from(args.bodyJson, 'utf8')
    let settled = false
    const finishResolve = (res: { statusCode: number; body: string }): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(res)
    }
    const finishReject = (err: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    }

    const req = https.request(
      {
        hostname: args.url.hostname,
        port: 443,
        path: `${args.url.pathname}${args.url.search}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': bodyBuf.length,
          Accept: 'application/json'
        }
      },
      (res) => {
        const statusCode = res.statusCode ?? 0
        if (statusCode >= 300 && statusCode < 400) {
          res.resume()
          finishReject(
            new RedactedWebhookError(
              'SSRF_BLOCKED',
              `Webhook redirect (HTTP ${statusCode}) rejected by strict no-redirect policy`
            )
          )
          return
        }
        const chunks: Buffer[] = []
        let total = 0
        res.on('data', (chunk: Buffer | string) => {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
          total += buf.length
          if (total > REDACTED_WEBHOOK_MAX_RESPONSE_BYTES) {
            res.destroy()
            finishReject(new RedactedWebhookError('HTTP_ERROR', 'Webhook response exceeded size cap'))
            return
          }
          chunks.push(buf)
        })
        res.on('end', () => {
          finishResolve({ statusCode, body: Buffer.concat(chunks).toString('utf8') })
        })
        res.on('error', (err) => {
          finishReject(new RedactedWebhookError('NETWORK_ERROR', err.message, err))
        })
      }
    )

    const timer = setTimeout(() => {
      req.destroy()
      finishReject(new RedactedWebhookError('NETWORK_ERROR', 'Webhook request timed out'))
    }, Math.max(500, Math.trunc(args.timeoutMs)))

    req.on('error', (err) => {
      finishReject(new RedactedWebhookError('NETWORK_ERROR', err.message, err))
    })

    req.write(bodyBuf)
    req.end()
  })
}

// ---------------------------------------------------------------------------
// 4. Service Class (safeStorage Persistence, Test & Brief Dispatch)
// ---------------------------------------------------------------------------

interface PersistedWebhookConfigFile {
  enabled: boolean
  provider: RedactedWebhookProvider
  encryptedWebhookUrlBase64: string | null
  maskedEndpoint: string | null
  autoPostMarketReview: boolean
  lastSentAt: string | null
  lastStatus: 'never' | 'ok' | 'error'
  lastError: string | null
  updatedAt: string
}

const DEFAULT_PERSISTED_WEBHOOK_CONFIG: PersistedWebhookConfigFile = {
  enabled: false,
  provider: 'feishu',
  encryptedWebhookUrlBase64: null,
  maskedEndpoint: null,
  autoPostMarketReview: false,
  lastSentAt: null,
  lastStatus: 'never',
  lastError: null,
  updatedAt: '1970-01-01T00:00:00.000Z'
}

export interface RedactedWebhookServiceOptions {
  securityDir: string
  safeStorage?: SafeStorageLike | null
  httpPostImpl?: WebhookHttpPostFn
  nowProvider?: () => Date
  getForbiddenAccountNames?: () => string[]
}

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${crypto.randomUUID()}`
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(tmp, filePath)
  } finally {
    if (fs.existsSync(tmp)) {
      try {
        fs.unlinkSync(tmp)
      } catch {
        // ignore
      }
    }
  }
}

export class RedactedWebhookService {
  private readonly configPath: string
  private readonly safeStorage: SafeStorageLike | null
  private readonly httpPostImpl: WebhookHttpPostFn
  private readonly nowProvider: () => Date
  private readonly getForbiddenAccountNames: () => string[]
  private config: PersistedWebhookConfigFile

  constructor(options: RedactedWebhookServiceOptions) {
    this.configPath = path.join(options.securityDir, REDACTED_WEBHOOK_CONFIG_FILE_NAME)
    this.safeStorage = options.safeStorage ?? null
    this.httpPostImpl = options.httpPostImpl ?? defaultWebhookHttpsPost
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.getForbiddenAccountNames = options.getForbiddenAccountNames ?? (() => [])
    this.config = this.loadFromDisk()
  }

  private loadFromDisk(): PersistedWebhookConfigFile {
    if (!fs.existsSync(this.configPath)) {
      return { ...DEFAULT_PERSISTED_WEBHOOK_CONFIG }
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as Partial<PersistedWebhookConfigFile>
      const provider: RedactedWebhookProvider =
        typeof raw.provider === 'string' &&
        (REDACTED_WEBHOOK_PROVIDERS as readonly string[]).includes(raw.provider)
          ? (raw.provider as RedactedWebhookProvider)
          : 'feishu'
      return {
        enabled: raw.enabled === true,
        provider,
        encryptedWebhookUrlBase64:
          typeof raw.encryptedWebhookUrlBase64 === 'string' && raw.encryptedWebhookUrlBase64.length > 0
            ? raw.encryptedWebhookUrlBase64
            : null,
        maskedEndpoint: typeof raw.maskedEndpoint === 'string' ? raw.maskedEndpoint : null,
        autoPostMarketReview: raw.autoPostMarketReview === true,
        lastSentAt: typeof raw.lastSentAt === 'string' ? raw.lastSentAt : null,
        lastStatus:
          raw.lastStatus === 'ok' || raw.lastStatus === 'error' ? raw.lastStatus : 'never',
        lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
        updatedAt:
          typeof raw.updatedAt === 'string' && raw.updatedAt
            ? raw.updatedAt
            : DEFAULT_PERSISTED_WEBHOOK_CONFIG.updatedAt
      }
    } catch {
      return { ...DEFAULT_PERSISTED_WEBHOOK_CONFIG }
    }
  }

  private saveToDisk(): void {
    atomicWriteJson(this.configPath, this.config)
  }

  public getConfig(): RedactedWebhookConfigRecord {
    return {
      enabled: this.config.enabled,
      provider: this.config.provider,
      hasWebhookUrl: Boolean(this.config.encryptedWebhookUrlBase64),
      maskedEndpoint: this.config.maskedEndpoint,
      autoPostMarketReview: this.config.autoPostMarketReview,
      safeStorageAvailable: isSafeStorageAvailableSync(this.safeStorage),
      lastSentAt: this.config.lastSentAt,
      lastStatus: this.config.lastStatus,
      lastError: this.config.lastError,
      updatedAt: this.config.updatedAt
    }
  }

  public updateConfig(input: UpdateRedactedWebhookConfigInput): RedactedWebhookConfigRecord {
    if (!input || typeof input !== 'object') {
      throw new RedactedWebhookError('VALIDATION_ERROR', 'Invalid webhook configuration payload')
    }

    const next: PersistedWebhookConfigFile = { ...this.config }

    if (input.provider !== undefined) {
      if (!(REDACTED_WEBHOOK_PROVIDERS as readonly string[]).includes(input.provider)) {
        throw new RedactedWebhookError('VALIDATION_ERROR', `Unsupported webhook provider "${String(input.provider)}"`)
      }
      next.provider = input.provider
    }

    if (input.clearWebhookUrl === true) {
      next.encryptedWebhookUrlBase64 = null
      next.maskedEndpoint = null
      next.enabled = false
    } else if (input.webhookUrl !== undefined && input.webhookUrl.trim().length > 0) {
      const validated = validateAllowedWebhookUrl(input.webhookUrl)
      if (!isSafeStorageAvailableSync(this.safeStorage) || !this.safeStorage) {
        throw new RedactedWebhookError(
          'SAFE_STORAGE_UNAVAILABLE',
          'OS credential encryption (safeStorage) is unavailable; webhook URL cannot be stored securely'
        )
      }
      const cipher = safeStorageEncryptSync(this.safeStorage, validated.url.toString())
      next.encryptedWebhookUrlBase64 = cipher.toString('base64')
      next.maskedEndpoint = maskWebhookEndpoint(validated.url.toString())
      next.provider = input.provider ?? validated.inferredProvider
    }

    if (input.enabled !== undefined) {
      if (input.enabled === true && !next.encryptedWebhookUrlBase64) {
        throw new RedactedWebhookError(
          'WEBHOOK_NOT_CONFIGURED',
          'Configure an allowlisted HTTPS webhook URL before enabling webhook notifications'
        )
      }
      next.enabled = Boolean(input.enabled)
    }

    if (input.autoPostMarketReview !== undefined) {
      next.autoPostMarketReview = Boolean(input.autoPostMarketReview)
    }

    next.updatedAt = this.nowProvider().toISOString()
    this.config = next
    this.saveToDisk()
    return this.getConfig()
  }

  private decryptConfiguredUrl(): { url: URL; host: string; provider: RedactedWebhookProvider } {
    if (!this.config.encryptedWebhookUrlBase64) {
      throw new RedactedWebhookError('WEBHOOK_NOT_CONFIGURED', 'No webhook URL is configured')
    }
    if (!isSafeStorageAvailableSync(this.safeStorage) || !this.safeStorage) {
      throw new RedactedWebhookError(
        'SAFE_STORAGE_UNAVAILABLE',
        'OS credential encryption (safeStorage) is unavailable; cannot decrypt webhook URL'
      )
    }
    const decrypted = safeStorageDecryptSync(
      this.safeStorage,
      Buffer.from(this.config.encryptedWebhookUrlBase64, 'base64')
    )
    const validated = validateAllowedWebhookUrl(decrypted)
    return {
      url: validated.url,
      host: validated.host,
      provider: this.config.provider ?? validated.inferredProvider
    }
  }

  public async testRedactedWebhook(): Promise<RedactedWebhookSendResult> {
    const today = this.nowProvider().toISOString().slice(0, 10)
    return this.dispatchInternal(
      {
        title: 'Gildstep Zero-Amount Webhook Connectivity Check',
        asOfDate: today,
        tickers: [],
        marketTags: ['LOCAL_PRIVACY_VERIFIED'],
        signalDirection: 'neutral',
        confidence: 'high',
        conclusion: 'Redacted notification channel verified. Monetary amounts and account names are never transmitted.'
      },
      { allowWhenDisabled: true }
    )
  }

  public async sendRedactedBriefWebhook(
    brief: RedactedWebhookBriefInput & Record<string, unknown>,
    extraForbiddenAccountNames: readonly string[] = []
  ): Promise<RedactedWebhookSendResult> {
    return this.dispatchInternal(brief, {
      allowWhenDisabled: false,
      extraForbiddenAccountNames
    })
  }

  private async dispatchInternal(
    brief: RedactedWebhookBriefInput & Record<string, unknown>,
    opts: { allowWhenDisabled: boolean; extraForbiddenAccountNames?: readonly string[] }
  ): Promise<RedactedWebhookSendResult> {
    const forbiddenAccounts = [
      ...this.getForbiddenAccountNames(),
      ...(opts.extraForbiddenAccountNames ?? [])
    ]
    // Always run the hard privacy sanitizer FIRST so privacy violations fail closed even if disabled!
    const sanitized = sanitizeWebhookPayload(brief, {
      forbiddenAccountNames: forbiddenAccounts,
      rejectRawMonetaryFields: true,
      nowProvider: this.nowProvider
    })

    if (!opts.allowWhenDisabled && !this.config.enabled) {
      throw new RedactedWebhookError(
        'WEBHOOK_DISABLED',
        'Redacted webhook push is disabled in Settings'
      )
    }

    const { url, host, provider } = this.decryptConfiguredUrl()
    const wireBody = buildProviderWebhookBody(provider, sanitized)
    const bodyJson = JSON.stringify(wireBody)

    // Final wire-level privacy assertion
    assertZeroMonetaryLeak(bodyJson, forbiddenAccounts)

    const sentAt = this.nowProvider().toISOString()
    try {
      const res = await this.httpPostImpl({
        url,
        bodyJson,
        timeoutMs: REDACTED_WEBHOOK_TIMEOUT_MS
      })
      const ok = res.statusCode >= 200 && res.statusCode < 300
      this.config.lastSentAt = sentAt
      this.config.lastStatus = ok ? 'ok' : 'error'
      this.config.lastError = ok ? null : `HTTP ${res.statusCode}`
      this.config.updatedAt = sentAt
      this.saveToDisk()

      return {
        sent: ok,
        provider,
        endpointHost: host,
        sanitizedPayload: sanitized,
        statusCode: res.statusCode,
        errorCode: ok ? null : 'HTTP_ERROR',
        message: ok
          ? `Redacted zero-amount brief sent to ${host}`
          : `Webhook endpoint ${host} returned HTTP ${res.statusCode}`,
        sentAt
      }
    } catch (err) {
      const code = err instanceof RedactedWebhookError ? err.code : 'NETWORK_ERROR'
      const message = err instanceof Error ? err.message : 'Webhook delivery failed'
      this.config.lastSentAt = sentAt
      this.config.lastStatus = 'error'
      this.config.lastError = message.slice(0, 200)
      this.config.updatedAt = sentAt
      this.saveToDisk()

      return {
        sent: false,
        provider,
        endpointHost: host,
        sanitizedPayload: sanitized,
        statusCode: null,
        errorCode: code,
        message,
        sentAt
      }
    }
  }
}

export function createRedactedWebhookService(
  options: RedactedWebhookServiceOptions
): RedactedWebhookService {
  return new RedactedWebhookService(options)
}
