// Strict Loopback-Only Local Ollama / LM Studio HTTP Client for Gildstep v1.9.0.
// Security invariant: ONLY `127.0.0.1` and `localhost` are ever accepted (fail-closed `SSRF_BLOCKED`).
// Connects directly over loopback TCP (`127.0.0.1`) with zero redirects and zero proxy leakage.

import http from 'node:http'
import https from 'node:https'
import type { OllamaModelInfo, OllamaModelsListResult } from '../../../shared/types/domain'

export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
export const OLLAMA_LIST_MODELS_TIMEOUT_MS = 3_000
export const OLLAMA_DEFAULT_COMPLETION_TIMEOUT_MS = 120_000
export const OLLAMA_MAX_RESPONSE_BYTES = 4 * 1024 * 1024 // 4 MiB safety cap

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost'])

export type OllamaLocalErrorCode =
  | 'SSRF_BLOCKED'
  | 'VALIDATION_ERROR'
  | 'UNREACHABLE'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'HTTP_ERROR'
  | 'EMPTY_RESPONSE'

export class OllamaLocalError extends Error {
  public readonly code: OllamaLocalErrorCode

  constructor(code: OllamaLocalErrorCode, message: string, cause?: unknown) {
    super(message)
    this.name = 'OllamaLocalError'
    this.code = code
    if (cause !== undefined) {
      ;(this as { cause?: unknown }).cause = cause
    }
  }
}

export interface LoopbackHttpRequestArgs {
  url: URL
  method: 'GET' | 'POST'
  bodyJson?: string
  timeoutMs: number
  signal?: AbortSignal
}

export interface LoopbackHttpResponse {
  statusCode: number
  body: string
}

export type LoopbackHttpRequestFn = (
  args: LoopbackHttpRequestArgs
) => Promise<LoopbackHttpResponse>

/**
 * Validates that a base URL strictly targets loopback (`127.0.0.1` or `localhost` ONLY).
 * Fails closed with `SSRF_BLOCKED` for ANY non-loopback hostname, private LAN IP, cloud metadata IP,
 * credentials in URL, or non-HTTP(S) scheme.
 */
export function validateLoopbackOllamaBaseUrl(rawBaseUrl?: string | null): URL {
  const trimmed = typeof rawBaseUrl === 'string' && rawBaseUrl.trim()
    ? rawBaseUrl.trim()
    : DEFAULT_OLLAMA_BASE_URL

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (err) {
    throw new OllamaLocalError('SSRF_BLOCKED', `Invalid local Ollama URL: "${trimmed}"`, err)
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new OllamaLocalError(
      'SSRF_BLOCKED',
      `Blocked non-HTTP(S) protocol "${parsed.protocol}" for local Ollama endpoint`
    )
  }

  if (parsed.username || parsed.password) {
    throw new OllamaLocalError(
      'SSRF_BLOCKED',
      'Embedded credentials in local Ollama URL are strictly forbidden'
    )
  }

  const host = parsed.hostname.toLowerCase()
  if (!ALLOWED_LOOPBACK_HOSTS.has(host)) {
    throw new OllamaLocalError(
      'SSRF_BLOCKED',
      `Non-loopback host "${parsed.hostname}" is strictly blocked; local Ollama only allows 127.0.0.1 or localhost`
    )
  }

  if (parsed.port) {
    const portNum = Number(parsed.port)
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new OllamaLocalError('VALIDATION_ERROR', `Invalid Ollama port "${parsed.port}"`)
    }
  }

  // Strip query, hash, and trailing slashes cleanly
  const normalizedPath = parsed.pathname.replace(/\/+$/, '')
  const normalized = new URL(
    `${parsed.protocol}//${host}${parsed.port ? `:${parsed.port}` : ''}${normalizedPath}`
  )
  return normalized
}

/**
 * Direct loopback HTTP(S) transport pinned to `127.0.0.1` (eliminates DNS rebinding for `localhost`,
 * ignores environment proxy variables, refuses redirects, and enforces strict byte & timeout bounds).
 */
export function defaultLoopbackRequest(
  args: LoopbackHttpRequestArgs
): Promise<LoopbackHttpResponse> {
  // Re-validate strictly at transport boundary
  validateLoopbackOllamaBaseUrl(args.url.origin)

  return new Promise<LoopbackHttpResponse>((resolve, reject) => {
    if (args.signal?.aborted) {
      reject(new OllamaLocalError('CANCELLED', 'Local Ollama request was cancelled'))
      return
    }

    const isHttps = args.url.protocol === 'https:'
    const port = args.url.port ? Number(args.url.port) : isHttps ? 443 : 80
    const pathAndQuery = `${args.url.pathname}${args.url.search}`
    const bodyBuf = args.bodyJson !== undefined ? Buffer.from(args.bodyJson, 'utf8') : null

    const headers: Record<string, string | number> = {
      Accept: 'application/json',
      Host: args.url.host
    }
    if (bodyBuf !== null) {
      headers['Content-Type'] = 'application/json; charset=utf-8'
      headers['Content-Length'] = bodyBuf.length
    }

    let settled = false
    const finishResolve = (res: LoopbackHttpResponse): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(res)
    }
    const finishReject = (err: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }

    const reqOptions: http.RequestOptions = {
      // Pin physical socket target strictly to IPv4 loopback 127.0.0.1 (zero DNS lookup / zero rebinding)
      hostname: '127.0.0.1',
      port,
      path: pathAndQuery,
      method: args.method,
      headers,
      agent: false
    }

    const req = isHttps ? https.request(reqOptions) : http.request(reqOptions)

    const timer = setTimeout(() => {
      req.destroy()
      finishReject(
        new OllamaLocalError(
          'TIMEOUT',
          `Local Ollama request timed out after ${Math.round(args.timeoutMs)}ms`
        )
      )
    }, Math.max(200, Math.trunc(args.timeoutMs)))

    const onAbort = (): void => {
      req.destroy()
      finishReject(new OllamaLocalError('CANCELLED', 'Local Ollama request was cancelled'))
    }
    args.signal?.addEventListener('abort', onAbort, { once: true })

    const cleanup = (): void => {
      clearTimeout(timer)
      args.signal?.removeEventListener('abort', onAbort)
    }

    req.on('response', (res) => {
      const statusCode = res.statusCode ?? 0
      // Never follow redirects (prevents loopback -> external SSRF via 30x)
      if (statusCode >= 300 && statusCode < 400) {
        res.resume()
        finishReject(
          new OllamaLocalError(
            'SSRF_BLOCKED',
            `Redirects (HTTP ${statusCode}) are strictly blocked on local Ollama requests`
          )
        )
        return
      }

      const chunks: Buffer[] = []
      let totalBytes = 0
      res.on('data', (chunk: Buffer | string) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        totalBytes += buf.length
        if (totalBytes > OLLAMA_MAX_RESPONSE_BYTES) {
          res.destroy()
          finishReject(
            new OllamaLocalError(
              'HTTP_ERROR',
              `Local Ollama response exceeded ${OLLAMA_MAX_RESPONSE_BYTES} byte safety cap`
            )
          )
          return
        }
        chunks.push(buf)
      })
      res.on('end', () => {
        finishResolve({
          statusCode,
          body: Buffer.concat(chunks).toString('utf8')
        })
      })
      res.on('error', (err) => {
        finishReject(new OllamaLocalError('UNREACHABLE', err.message, err))
      })
    })

    req.on('error', (err) => {
      finishReject(new OllamaLocalError('UNREACHABLE', err.message, err))
    })

    if (bodyBuf !== null) {
      req.write(bodyBuf)
    }
    req.end()
  })
}

function buildEndpointUrl(base: URL, suffixPath: string): URL {
  const basePath = base.pathname.replace(/\/+$/, '')
  const cleanSuffix = suffixPath.startsWith('/') ? suffixPath : `/${suffixPath}`
  // Avoid duplicating /v1 if user configured http://127.0.0.1:1234/v1
  const combinedPath =
    basePath.endsWith('/v1') && cleanSuffix.startsWith('/v1/')
      ? `${basePath}${cleanSuffix.slice(3)}`
      : `${basePath}${cleanSuffix}`
  return new URL(`${base.origin}${combinedPath}`)
}

function parseOllamaTagsBody(body: string): OllamaModelInfo[] {
  const parsed = JSON.parse(body) as {
    models?: Array<{
      name?: unknown
      model?: unknown
      size?: unknown
      modified_at?: unknown
      digest?: unknown
      details?: { family?: unknown; parameter_size?: unknown }
    }>
  }
  const rawModels = Array.isArray(parsed?.models) ? parsed.models : []
  const models: OllamaModelInfo[] = []
  for (const item of rawModels) {
    const name =
      typeof item?.name === 'string' && item.name.trim()
        ? item.name.trim()
        : typeof item?.model === 'string' && item.model.trim()
          ? item.model.trim()
          : null
    if (!name) continue
    models.push({
      name,
      sizeBytes: typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : null,
      modifiedAt: typeof item.modified_at === 'string' ? item.modified_at : null,
      digest: typeof item.digest === 'string' ? item.digest : null,
      family: typeof item.details?.family === 'string' ? item.details.family : null,
      parameterSize:
        typeof item.details?.parameter_size === 'string' ? item.details.parameter_size : null
    })
  }
  return models
}

function parseOpenAiModelsBody(body: string): OllamaModelInfo[] {
  const parsed = JSON.parse(body) as {
    data?: Array<{ id?: unknown }>
  }
  const rows = Array.isArray(parsed?.data) ? parsed.data : []
  const models: OllamaModelInfo[] = []
  for (const row of rows) {
    if (typeof row?.id !== 'string' || !row.id.trim()) continue
    models.push({
      name: row.id.trim(),
      sizeBytes: null,
      modifiedAt: null,
      digest: null,
      family: null,
      parameterSize: null
    })
  }
  return models
}

export interface ListLocalOllamaModelsOptions {
  timeoutMs?: number
  signal?: AbortSignal
  requestImpl?: LoopbackHttpRequestFn
  nowProvider?: () => Date
}

/**
 * Discovers installed local models from `GET http://127.0.0.1:11434/api/tags` (with automatic
 * `/v1/models` fallback for LM Studio on loopback).
 * - Throws `OllamaLocalError('SSRF_BLOCKED')` immediately for ANY non-loopback URL.
 * - Returns a clean offline empty list (`reachable: false, models: []`) when Ollama is not running.
 */
export async function listLocalOllamaModels(
  baseUrl?: string | null,
  options: ListLocalOllamaModelsOptions = {}
): Promise<OllamaModelsListResult> {
  // Always fail closed on non-loopback URLs!
  const validatedBase = validateLoopbackOllamaBaseUrl(baseUrl)
  const requestImpl = options.requestImpl ?? defaultLoopbackRequest
  const timeoutMs = Math.max(200, Math.min(15_000, Math.trunc(options.timeoutMs ?? OLLAMA_LIST_MODELS_TIMEOUT_MS)))
  const checkedAt = (options.nowProvider ?? (() => new Date()))().toISOString()

  try {
    const tagsUrl = buildEndpointUrl(validatedBase, '/api/tags')
    const res = await requestImpl({
      url: tagsUrl,
      method: 'GET',
      timeoutMs,
      signal: options.signal
    })
    if (res.statusCode >= 200 && res.statusCode < 300) {
      const models = parseOllamaTagsBody(res.body)
      return {
        baseUrl: validatedBase.toString().replace(/\/+$/, ''),
        reachable: true,
        models,
        errorMessage: null,
        checkedAt
      }
    }

    // Fallback to OpenAI-compatible `/v1/models` (e.g. LM Studio) when `/api/tags` returns 404/405
    if (res.statusCode === 404 || res.statusCode === 405) {
      const v1Url = buildEndpointUrl(validatedBase, '/v1/models')
      const v1Res = await requestImpl({
        url: v1Url,
        method: 'GET',
        timeoutMs,
        signal: options.signal
      })
      if (v1Res.statusCode >= 200 && v1Res.statusCode < 300) {
        const models = parseOpenAiModelsBody(v1Res.body)
        return {
          baseUrl: validatedBase.toString().replace(/\/+$/, ''),
          reachable: true,
          models,
          errorMessage: null,
          checkedAt
        }
      }
    }

    return {
      baseUrl: validatedBase.toString().replace(/\/+$/, ''),
      reachable: false,
      models: [],
      errorMessage: `Local Ollama endpoint returned HTTP ${res.statusCode}`,
      checkedAt
    }
  } catch (err) {
    if (err instanceof OllamaLocalError && err.code === 'SSRF_BLOCKED') {
      throw err
    }
    return {
      baseUrl: validatedBase.toString().replace(/\/+$/, ''),
      reachable: false,
      models: [],
      errorMessage: err instanceof Error ? err.message : 'Local Ollama service is not running',
      checkedAt
    }
  }
}

export interface RunOllamaCompletionInput {
  baseUrl?: string | null
  model: string
  systemPrompt?: string
  userPrompt: string
  timeoutMs?: number
  jsonFormat?: boolean
  apiMode?: 'auto' | 'ollama_chat' | 'openai_compat'
  signal?: AbortSignal
  requestImpl?: LoopbackHttpRequestFn
}

export interface RunOllamaCompletionResult {
  text: string
  model: string
  endpointUsed: '/api/chat' | '/v1/chat/completions'
  durationMs: number
}

function extractOllamaChatContent(body: string): { text: string; model: string | null } {
  const parsed = JSON.parse(body) as {
    model?: unknown
    message?: { content?: unknown }
    response?: unknown
    error?: unknown
  }
  if (typeof parsed?.error === 'string' && parsed.error.trim()) {
    throw new OllamaLocalError('HTTP_ERROR', `Ollama error: ${parsed.error.trim()}`)
  }
  const text =
    typeof parsed?.message?.content === 'string'
      ? parsed.message.content.trim()
      : typeof parsed?.response === 'string'
        ? parsed.response.trim()
        : ''
  const model = typeof parsed?.model === 'string' && parsed.model.trim() ? parsed.model.trim() : null
  return { text, model }
}

function extractOpenAiChatContent(body: string): { text: string; model: string | null } {
  const parsed = JSON.parse(body) as {
    model?: unknown
    choices?: Array<{ message?: { content?: unknown }; text?: unknown }>
    error?: { message?: unknown } | string
  }
  if (parsed?.error) {
    const errMsg =
      typeof parsed.error === 'string'
        ? parsed.error
        : typeof parsed.error?.message === 'string'
          ? parsed.error.message
          : 'OpenAI-compatible endpoint returned an error'
    throw new OllamaLocalError('HTTP_ERROR', errMsg)
  }
  const first = Array.isArray(parsed?.choices) ? parsed.choices[0] : undefined
  const text =
    typeof first?.message?.content === 'string'
      ? first.message.content.trim()
      : typeof first?.text === 'string'
        ? first.text.trim()
        : ''
  const model = typeof parsed?.model === 'string' && parsed.model.trim() ? parsed.model.trim() : null
  return { text, model }
}

/**
 * Executes a non-streaming completion against a strictly loopback-only local Ollama (`/api/chat`)
 * or OpenAI-compatible LM Studio (`/v1/chat/completions`) runtime.
 */
export async function runOllamaCompletion(
  input: RunOllamaCompletionInput
): Promise<RunOllamaCompletionResult> {
  const validatedBase = validateLoopbackOllamaBaseUrl(input.baseUrl)
  const model = typeof input.model === 'string' ? input.model.trim() : ''
  if (!model || model.length > 120) {
    throw new OllamaLocalError('VALIDATION_ERROR', 'A valid local Ollama model name is required')
  }
  if (typeof input.userPrompt !== 'string' || !input.userPrompt.trim()) {
    throw new OllamaLocalError('VALIDATION_ERROR', 'Prompt text is required for Ollama completion')
  }

  const requestImpl = input.requestImpl ?? defaultLoopbackRequest
  const timeoutMs = Math.max(
    1_000,
    Math.min(600_000, Math.trunc(input.timeoutMs ?? OLLAMA_DEFAULT_COMPLETION_TIMEOUT_MS))
  )
  const apiMode = input.apiMode ?? 'auto'
  const startedAt = Date.now()

  const messages: Array<{ role: 'system' | 'user'; content: string }> = []
  if (input.systemPrompt && input.systemPrompt.trim()) {
    messages.push({ role: 'system', content: input.systemPrompt })
  }
  messages.push({ role: 'user', content: input.userPrompt })

  const tryOpenAiCompat = async (): Promise<RunOllamaCompletionResult> => {
    const url = buildEndpointUrl(validatedBase, '/v1/chat/completions')
    const bodyObj: Record<string, unknown> = {
      model,
      messages,
      stream: false,
      temperature: 0.2
    }
    if (input.jsonFormat) {
      bodyObj.response_format = { type: 'json_object' }
    }
    const res = await requestImpl({
      url,
      method: 'POST',
      bodyJson: JSON.stringify(bodyObj),
      timeoutMs,
      signal: input.signal
    })
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new OllamaLocalError(
        'HTTP_ERROR',
        `Local /v1/chat/completions failed with HTTP ${res.statusCode}: ${res.body.slice(0, 200)}`
      )
    }
    const extracted = extractOpenAiChatContent(res.body)
    if (!extracted.text) {
      throw new OllamaLocalError('EMPTY_RESPONSE', 'Local model returned an empty completion')
    }
    return {
      text: extracted.text,
      model: extracted.model ?? model,
      endpointUsed: '/v1/chat/completions',
      durationMs: Math.max(0, Date.now() - startedAt)
    }
  }

  if (apiMode === 'openai_compat') {
    return tryOpenAiCompat()
  }

  // Primary: Ollama native `/api/chat`
  const ollamaUrl = buildEndpointUrl(validatedBase, '/api/chat')
  const ollamaPayload: Record<string, unknown> = {
    model,
    messages,
    stream: false
  }
  if (input.jsonFormat) {
    ollamaPayload.format = 'json'
  }
  const ollamaRes = await requestImpl({
    url: ollamaUrl,
    method: 'POST',
    bodyJson: JSON.stringify(ollamaPayload),
    timeoutMs,
    signal: input.signal
  })

  if (ollamaRes.statusCode >= 200 && ollamaRes.statusCode < 300) {
    const extracted = extractOllamaChatContent(ollamaRes.body)
    if (!extracted.text) {
      throw new OllamaLocalError('EMPTY_RESPONSE', 'Local Ollama model returned an empty completion')
    }
    return {
      text: extracted.text,
      model: extracted.model ?? model,
      endpointUsed: '/api/chat',
      durationMs: Math.max(0, Date.now() - startedAt)
    }
  }

  // Automatic fallback to `/v1/chat/completions` when running against LM Studio or OpenAI-compatible local server
  if (apiMode === 'auto' && (ollamaRes.statusCode === 404 || ollamaRes.statusCode === 405)) {
    return tryOpenAiCompat()
  }

  throw new OllamaLocalError(
    'HTTP_ERROR',
    `Local Ollama /api/chat failed with HTTP ${ollamaRes.statusCode}: ${ollamaRes.body.slice(0, 200)}`
  )
}
