// Direct API Key AI Provider Client (`api_key`, docs/V1_4_CONTRACT.md Section B.1).
// Supports `openai_compatible`, `anthropic`, and `gemini` with zero external dependencies.
// Enforces `AiProviderPolicy` (strict HTTPS except loopback, blocks link-local/metadata IPs,
// URL credentials, and 3xx redirects; API key encrypted at rest via Electron safeStorage).

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  isSafeStorageAvailableSync,
  safeStorageDecryptSync,
  safeStorageEncryptSync,
  type SafeStorageLike
} from '../ocr/ocrService'
import { isLinkLocalIp, isLoopbackIp, isWildcardBindAddress } from '../sync/NetworkPolicies'

export const AI_PROVIDER_SESSION_PARTITION = 'persist:ai-provider' as const
export const AI_API_KEY_SECRET_FILENAME = 'ai-api-key.enc.bin' as const

export type AgentApiKeyProtocol = 'openai_compatible' | 'anthropic' | 'gemini'

export interface DirectApiKeyNonSecretConfig {
  providerProtocol: AgentApiKeyProtocol
  baseUrl: string
  model: string
  timeoutSeconds: number
  hasStoredApiKey: boolean
  updatedAt: string
}

export const DEFAULT_DIRECT_API_KEY_CONFIG: DirectApiKeyNonSecretConfig = {
  providerProtocol: 'openai_compatible',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4.1-mini',
  timeoutSeconds: 60,
  hasStoredApiKey: false,
  updatedAt: '1970-01-01T00:00:00.000Z'
}

export class DirectApiKeyError extends Error {
  public readonly code:
    | 'INVALID_URL'
    | 'POLICY_VIOLATION'
    | 'REDIRECT_BLOCKED'
    | 'SAFE_STORAGE_UNAVAILABLE'
    | 'API_KEY_MISSING'
    | 'HTTP_ERROR'
    | 'INVALID_RESPONSE'
    | 'TIMEOUT'
    | 'NETWORK_ERROR'

  constructor(code: DirectApiKeyError['code'], message: string) {
    super(message)
    this.name = 'DirectApiKeyError'
    this.code = code
  }
}

export function validateAiProviderBaseUrl(rawUrl: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new DirectApiKeyError('INVALID_URL', 'AI provider baseUrl must be a valid URL')
  }

  const protocol = parsed.protocol.toLowerCase()
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()

  if (parsed.username || parsed.password) {
    throw new DirectApiKeyError('POLICY_VIOLATION', 'AI provider baseUrl forbids embedded credentials')
  }
  if (isWildcardBindAddress(host)) {
    throw new DirectApiKeyError('POLICY_VIOLATION', 'AI provider baseUrl forbids wildcard host')
  }
  if (isLinkLocalIp(host)) {
    throw new DirectApiKeyError('POLICY_VIOLATION', 'AI provider baseUrl blocks link-local/metadata IPs')
  }

  if (protocol === 'https:') {
    return parsed
  }
  if (protocol === 'http:' && isLoopbackIp(host)) {
    return parsed
  }

  throw new DirectApiKeyError(
    'POLICY_VIOLATION',
    'AiProviderPolicy requires https:// (plaintext http:// is permitted only for loopback hosts)'
  )
}

export function saveEncryptedAiApiKey(
  securityDir: string,
  safeStorage: SafeStorageLike | null | undefined,
  apiKey: string
): void {
  const trimmed = apiKey.trim()
  if (!trimmed) {
    throw new DirectApiKeyError('API_KEY_MISSING', 'API key cannot be empty')
  }
  if (!isSafeStorageAvailableSync(safeStorage) || !safeStorage) {
    throw new DirectApiKeyError(
      'SAFE_STORAGE_UNAVAILABLE',
      'OS safeStorage encryption is unavailable; refusing to persist AI API key in plaintext'
    )
  }
  fs.mkdirSync(securityDir, { recursive: true })
  const secretPath = path.join(securityDir, AI_API_KEY_SECRET_FILENAME)
  const sealed = safeStorageEncryptSync(safeStorage, trimmed)
  const tmpPath = `${secretPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(tmpPath, sealed)
  fs.renameSync(tmpPath, secretPath)
}

export function readEncryptedAiApiKey(
  securityDir: string,
  safeStorage: SafeStorageLike | null | undefined
): string | null {
  const secretPath = path.join(securityDir, AI_API_KEY_SECRET_FILENAME)
  if (!fs.existsSync(secretPath)) return null
  if (!isSafeStorageAvailableSync(safeStorage) || !safeStorage) {
    return null
  }
  try {
    const sealed = fs.readFileSync(secretPath)
    const plain = safeStorageDecryptSync(safeStorage, sealed).trim()
    return plain.length > 0 ? plain : null
  } catch {
    return null
  }
}

export function hasEncryptedAiApiKey(securityDir: string): boolean {
  const secretPath = path.join(securityDir, AI_API_KEY_SECRET_FILENAME)
  try {
    return fs.existsSync(secretPath) && fs.statSync(secretPath).size > 0
  } catch {
    return false
  }
}

export function clearEncryptedAiApiKey(securityDir: string): void {
  const secretPath = path.join(securityDir, AI_API_KEY_SECRET_FILENAME)
  try {
    if (fs.existsSync(secretPath)) {
      fs.rmSync(secretPath, { force: true })
    }
  } catch {
    // Best-effort clear
  }
}

export interface DirectApiKeyRequestSpec {
  url: string
  headers: Record<string, string>
  bodyJson: string
}

export function buildDirectApiKeyRequest(input: {
  protocol: AgentApiKeyProtocol
  baseUrl: string
  model: string
  apiKey: string
  systemPrompt?: string
  userPrompt: string
  maxTokens?: number
  jsonMode?: boolean
}): DirectApiKeyRequestSpec {
  const validated = validateAiProviderBaseUrl(input.baseUrl)
  const cleanBase = validated.toString().replace(/\/+$/, '')
  const model = input.model.trim()
  const maxTokens = Math.max(256, Math.min(16_384, Math.trunc(input.maxTokens ?? 4096)))

  if (input.protocol === 'openai_compatible') {
    const url = `${cleanBase}/chat/completions`
    const messages: Array<{ role: 'system' | 'user'; content: string }> = []
    if (input.systemPrompt?.trim()) {
      messages.push({ role: 'system', content: input.systemPrompt.trim() })
    }
    messages.push({ role: 'user', content: input.userPrompt })
    const body: Record<string, unknown> = {
      model,
      messages,
      temperature: 0.2,
      max_tokens: maxTokens
    }
    if (input.jsonMode) {
      body.response_format = { type: 'json_object' }
    }
    return {
      url,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${input.apiKey}`
      },
      bodyJson: JSON.stringify(body)
    }
  }

  if (input.protocol === 'anthropic') {
    const url = /\/v1$/i.test(cleanBase) ? `${cleanBase}/messages` : `${cleanBase}/v1/messages`
    const body: Record<string, unknown> = {
      model,
      max_tokens: maxTokens,
      messages: [{ role: 'user', content: input.userPrompt }]
    }
    if (input.systemPrompt?.trim()) {
      body.system = input.systemPrompt.trim()
    }
    return {
      url,
      headers: {
        'content-type': 'application/json',
        'x-api-key': input.apiKey,
        'anthropic-version': '2023-06-01'
      },
      bodyJson: JSON.stringify(body)
    }
  }

  // Gemini: NEVER place API key in URL query string (?key=...)! Strictly x-goog-api-key header.
  const encodedModel = encodeURIComponent(model)
  const url = /\/v1beta$/i.test(cleanBase)
    ? `${cleanBase}/models/${encodedModel}:generateContent`
    : `${cleanBase}/v1beta/models/${encodedModel}:generateContent`

  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts: [{ text: input.userPrompt }] }],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: maxTokens,
      ...(input.jsonMode ? { responseMimeType: 'application/json' } : {})
    }
  }
  if (input.systemPrompt?.trim()) {
    body.systemInstruction = { parts: [{ text: input.systemPrompt.trim() }] }
  }
  return {
    url,
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': input.apiKey
    },
    bodyJson: JSON.stringify(body)
  }
}

export function extractDirectApiKeyResponseText(
  protocol: AgentApiKeyProtocol,
  payload: unknown
): string {
  if (!payload || typeof payload !== 'object') {
    throw new DirectApiKeyError('INVALID_RESPONSE', 'Provider returned non-JSON object response')
  }
  const obj = payload as Record<string, unknown>

  if (protocol === 'openai_compatible') {
    const choices = Array.isArray(obj.choices) ? obj.choices : []
    const first = choices[0] as Record<string, unknown> | undefined
    const msg = first?.message as Record<string, unknown> | undefined
    const content = msg?.content
    if (typeof content === 'string' && content.trim().length > 0) {
      return content.trim()
    }
    throw new DirectApiKeyError('INVALID_RESPONSE', 'OpenAI-compatible response missing choices[0].message.content')
  }

  if (protocol === 'anthropic') {
    const blocks = Array.isArray(obj.content) ? obj.content : []
    const texts = blocks
      .map((b) =>
        b && typeof b === 'object' && (b as Record<string, unknown>).type === 'text'
          ? String((b as Record<string, unknown>).text ?? '')
          : ''
      )
      .filter((t) => t.length > 0)
    if (texts.length > 0) return texts.join('\n').trim()
    throw new DirectApiKeyError('INVALID_RESPONSE', 'Anthropic response missing text content blocks')
  }

  // Gemini
  const candidates = Array.isArray(obj.candidates) ? obj.candidates : []
  const firstCand = candidates[0] as Record<string, unknown> | undefined
  const contentObj = firstCand?.content as Record<string, unknown> | undefined
  const parts = Array.isArray(contentObj?.parts) ? contentObj.parts : []
  const texts = parts
    .map((p) => (p && typeof p === 'object' ? String((p as Record<string, unknown>).text ?? '') : ''))
    .filter((t) => t.length > 0)
  if (texts.length > 0) return texts.join('\n').trim()
  throw new DirectApiKeyError('INVALID_RESPONSE', 'Gemini response missing candidates[0].content.parts')
}

export type DirectApiKeyFetchFn = (url: string, init: RequestInit) => Promise<Response>

export const MAX_AI_PROVIDER_RESPONSE_BYTES = 2 * 1024 * 1024 // 2 MiB hard response cap

async function readBoundedResponseText(resp: Response, maxBytes: number): Promise<string> {
  const contentLenHeader = resp.headers?.get?.('content-length')
  if (contentLenHeader) {
    const declared = Number.parseInt(contentLenHeader, 10)
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new DirectApiKeyError('INVALID_RESPONSE', 'AI provider response exceeded 2 MiB safety cap')
    }
  }
  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) {
          totalBytes += value.byteLength
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined)
            throw new DirectApiKeyError(
              'INVALID_RESPONSE',
              'AI provider response exceeded 2 MiB safety cap'
            )
          }
          chunks.push(value)
        }
      }
    } finally {
      reader.releaseLock()
    }
    return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8')
  }
  const text = await resp.text()
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new DirectApiKeyError('INVALID_RESPONSE', 'AI provider response exceeded 2 MiB safety cap')
  }
  return text
}

export async function runDirectApiKeyCompletion(input: {
  protocol: AgentApiKeyProtocol
  baseUrl: string
  model: string
  apiKey: string
  systemPrompt?: string
  userPrompt: string
  timeoutSeconds?: number
  maxTokens?: number
  jsonMode?: boolean
  signal?: AbortSignal
  fetchFn?: DirectApiKeyFetchFn
}): Promise<{ text: string; model: string; protocol: AgentApiKeyProtocol }> {
  const spec = buildDirectApiKeyRequest(input)
  // Double-check outbound URL policy before sending any key material
  validateAiProviderBaseUrl(spec.url)

  const fetchImpl: DirectApiKeyFetchFn = input.fetchFn ?? ((url, init) => fetch(url, init))
  const timeoutMs = Math.max(5_000, Math.min(300_000, Math.trunc((input.timeoutSeconds ?? 60) * 1000)))
  const controller = new AbortController()
  const onExternalAbort = (): void => controller.abort(new Error('cancelled'))
  input.signal?.addEventListener('abort', onExternalAbort, { once: true })
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs)

  try {
    const resp = await fetchImpl(spec.url, {
      method: 'POST',
      headers: spec.headers,
      body: spec.bodyJson,
      redirect: 'manual',
      signal: controller.signal
    })
    if (resp.status >= 300 && resp.status < 400) {
      throw new DirectApiKeyError(
        'REDIRECT_BLOCKED',
        `AiProviderPolicy rejected HTTP ${resp.status} redirect`
      )
    }
    if (!resp.ok) {
      // Never echo headers, request URL query, or sensitive raw body in error messages
      throw new DirectApiKeyError('HTTP_ERROR', `AI provider returned HTTP ${resp.status}`)
    }
    let parsed: unknown
    try {
      const rawText = await readBoundedResponseText(resp, MAX_AI_PROVIDER_RESPONSE_BYTES)
      parsed = JSON.parse(rawText)
    } catch (err) {
      if (err instanceof DirectApiKeyError) throw err
      throw new DirectApiKeyError('INVALID_RESPONSE', 'AI provider returned invalid JSON')
    }
    const text = extractDirectApiKeyResponseText(input.protocol, parsed)
    return { text, model: input.model, protocol: input.protocol }
  } catch (err) {
    if (err instanceof DirectApiKeyError) throw err
    if (controller.signal.aborted) {
      throw new DirectApiKeyError('TIMEOUT', 'AI provider request timed out or was cancelled')
    }
    throw new DirectApiKeyError('NETWORK_ERROR', 'AI provider network request failed')
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener('abort', onExternalAbort)
  }
}
