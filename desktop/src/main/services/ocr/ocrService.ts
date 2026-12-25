import { getAppLocale, tShared } from '../../../shared/i18n/core'
import { execFile as nodeExecFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_APP_SETTINGS,
  type CredentialSecretState,
  type OcrEngineMode,
  type OcrParseResult,
  type OcrSettingsRecord,
  type ProxyConfig,
  type UpdateOcrSettingsInput
} from '../../../shared/types/domain'
import { parseOcrTextToCandidates } from '../../../shared/engine/ocrParser'
import {
  type ElectronSessionLike,
  toElectronProxyConfig
} from '../quotes/sessionClient'
import {
  type DnsLookupFn,
  defaultDnsLookup,
  validateSafeCustomFeedUrl
} from '../intel/intelService'

export const BYOK_AI_SESSION_PARTITION = 'persist:byok-ai' as const
export const MAX_OCR_IMAGE_BYTES = 10 * 1024 * 1024 // 10 MiB
export const MAX_OCR_IMAGE_DIMENSION = 4096
export const TESSERACT_TIMEOUT_MS = 20_000

function getStandardWindowsTesseractCandidates(): string[] {
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(
    (item): item is string => typeof item === 'string' && item.trim().length > 0
  )
  return Array.from(new Set(roots.map((root) => path.join(root, 'Tesseract-OCR', 'tesseract.exe'))))
}

const ALLOWED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp'])
export const SAFE_TESSERACT_LANG_RE = /^[a-zA-Z0-9_][a-zA-Z0-9_+-]{0,39}$/

export function isValidTesseractLang(lang: string): boolean {
  return SAFE_TESSERACT_LANG_RE.test(lang)
}

/**
 * On Windows, Tesseract/Leptonica fails to open paths containing non-ASCII / CJK characters
 * under non-UTF-8 locales. Stages into a restricted app-private or per-run ASCII temp subdir;
 * if NO private pure-ASCII directory is available, falls back to streaming via Tesseract `stdin`
 * so raw financial screenshots are NEVER written to a drive root or shared directory (P1-10).
 */
export function prepareTesseractImagePath(
  resolvedPath: string,
  imageBuffer: Buffer,
  ext: string,
  platform: NodeJS.Platform = process.platform,
  tempDir: string = os.tmpdir(),
  privateBaseDir?: string
): { targetPath: string; stdinBuffer?: Buffer; cleanup: () => void } {
  const safeExt = ALLOWED_IMAGE_EXTENSIONS.has(ext.toLowerCase()) ? ext.toLowerCase() : '.png'
  const needsAsciiStage = platform === 'win32' && /[^\x20-\x7E]/.test(resolvedPath)
  if (!needsAsciiStage) {
    return { targetPath: resolvedPath, cleanup: () => {} }
  }

  const asciiPrivateDir =
    privateBaseDir && privateBaseDir.trim().length > 0 && !/[^\x20-\x7E]/.test(privateBaseDir)
      ? privateBaseDir
      : null
  const asciiTempDir = tempDir && tempDir.trim().length > 0 && !/[^\x20-\x7E]/.test(tempDir) ? tempDir : null
  const stageRoot = asciiPrivateDir ?? asciiTempDir

  if (!stageRoot) {
    // Both source path and all private/temp directories contain non-ASCII:
    // stream via stdin directly — NEVER write sensitive screenshots to a drive root or shared root!
    return { targetPath: 'stdin', stdinBuffer: imageBuffer, cleanup: () => {} }
  }

  fs.mkdirSync(stageRoot, { recursive: true, mode: 0o700 })
  const stageSubdir = fs.mkdtempSync(path.join(stageRoot, 'gildstep-ocr-'))
  try {
    fs.chmodSync(stageSubdir, 0o700)
  } catch {
    // Windows ACLs govern directory ownership; chmod is best-effort.
  }
  const tempPath = path.join(stageSubdir, `img-${crypto.randomUUID()}${safeExt}`)
  fs.writeFileSync(tempPath, imageBuffer, { mode: 0o600 })
  return {
    targetPath: tempPath,
    cleanup: () => {
      try {
        fs.rmSync(stageSubdir, { recursive: true, force: true })
      } catch {
        // best-effort temp cleanup
      }
    }
  }
}

export type SafeStorageAsyncDecryptResult = string | { result: string; shouldReEncrypt?: boolean }

/**
 * Minimal Electron `safeStorage` surface used by local credential stores.
 * The synchronous pair is deprecated upstream but still present on Electron 45 (and relied upon by synchronous
 * readers); the helpers below still feature-detect it at runtime. The asynchronous pair is optional and
 * feature-detected so the same code runs on Electron 45 and newer runtimes.
 */
export interface SafeStorageLike {
  isEncryptionAvailable: () => boolean
  encryptString: (plainText: string) => Buffer
  decryptString: (encrypted: Buffer) => string
  isAsyncEncryptionAvailable?: () => Promise<boolean>
  encryptStringAsync?: (plainText: string) => Promise<Buffer>
  decryptStringAsync?: (encrypted: Buffer) => Promise<SafeStorageAsyncDecryptResult>
}

/** Synchronous availability check; never throws. */
export function isSafeStorageAvailableSync(storage: SafeStorageLike | null | undefined): boolean {
  if (!storage) return false
  try {
    return storage.isEncryptionAvailable() === true
  } catch {
    return false
  }
}

/** Async availability check: prefers `isAsyncEncryptionAvailable` when present, falls back to the sync probe. */
export async function isSafeStorageAvailableAsync(
  storage: SafeStorageLike | null | undefined
): Promise<boolean> {
  if (!storage) return false
  if (typeof storage.isAsyncEncryptionAvailable === 'function') {
    try {
      if ((await storage.isAsyncEncryptionAvailable()) === true) return true
    } catch {
      // fall through to the synchronous probe
    }
  }
  return isSafeStorageAvailableSync(storage)
}

/** Synchronous encrypt (required by synchronous call chains). Throws when the runtime lacks it. */
export function safeStorageEncryptSync(storage: SafeStorageLike, plainText: string): Buffer {
  if (typeof storage.encryptString !== 'function') {
    throw new Error('safeStorage synchronous encryption is not available on this runtime')
  }
  return storage.encryptString(plainText)
}

/** Synchronous decrypt (required by synchronous call chains). Throws when the runtime lacks it. */
export function safeStorageDecryptSync(storage: SafeStorageLike, encrypted: Buffer): string {
  if (typeof storage.decryptString !== 'function') {
    throw new Error('safeStorage synchronous decryption is not available on this runtime')
  }
  return storage.decryptString(encrypted)
}

/**
 * Async-compatible encrypt.
 * While the synchronous encryptor exists it is used first so the resulting ciphertext stays readable by
 * synchronous readers (`getSettings()` etc.); runtimes that dropped it use `encryptStringAsync`.
 */
export async function safeStorageEncryptAsync(storage: SafeStorageLike, plainText: string): Promise<Buffer> {
  if (typeof storage.encryptString === 'function') {
    return storage.encryptString(plainText)
  }
  if (typeof storage.encryptStringAsync === 'function') {
    return Buffer.from(await storage.encryptStringAsync(plainText))
  }
  throw new Error('safeStorage encryption is not available on this runtime')
}

/**
 * Async-compatible decrypt: prefers `decryptStringAsync` (documented to read data produced by
 * `encryptString`), handles both `{ result }` and plain-string resolutions, and falls back to the sync API.
 */
export async function safeStorageDecryptAsync(storage: SafeStorageLike, encrypted: Buffer): Promise<string> {
  if (typeof storage.decryptStringAsync === 'function') {
    try {
      const resolved = await storage.decryptStringAsync(encrypted)
      if (typeof resolved === 'string') return resolved
      if (resolved && typeof resolved.result === 'string') return resolved.result
      throw new Error('safeStorage async decryption returned an unexpected shape')
    } catch (asyncErr) {
      if (typeof storage.decryptString !== 'function') throw asyncErr
    }
  }
  return safeStorageDecryptSync(storage, encrypted)
}

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: {
    shell: false
    windowsHide: boolean
    timeout: number
    maxBuffer: number
    env: NodeJS.ProcessEnv
    signal?: AbortSignal
    stdinBuffer?: Buffer
  }
) => Promise<{ stdout: string; stderr: string }>

export type OllamaRequestFn = (
  url: URL,
  bodyJson: string,
  signal?: AbortSignal
) => Promise<{ statusCode: number; body: string }>

export type OcrServiceErrorCode =
  | 'VALIDATION_ERROR'
  | 'SAFE_STORAGE_UNAVAILABLE'
  | 'EXTERNAL_CONFIRM_REQUIRED'
  | 'SSRF_BLOCKED'
  | 'PROXY_UNREACHABLE'
  | 'BYOK_NOT_CONFIGURED'
  | 'IO_ERROR'

export class OcrServiceError extends Error {
  public readonly code: OcrServiceErrorCode

  constructor(code: OcrServiceErrorCode, message: string, cause?: unknown) {
    super(message)
    this.name = 'OcrServiceError'
    this.code = code
    if (cause !== undefined) {
      ;(this as { cause?: unknown }).cause = cause
    }
  }
}

interface PersistedOcrConfig {
  engineMode: OcrEngineMode
  tesseractPath: string | null
  tesseractLang: string
  ollamaBaseUrl: string
  ollamaModel: string
  byokEnabled: boolean
  byokEndpointUrl: string
  byokModel: string
  byokApiKeyTargetKey: string | null
}

const DEFAULT_PERSISTED_OCR_CONFIG: PersistedOcrConfig = {
  engineMode: 'local_tesseract',
  tesseractPath: null,
  tesseractLang: 'chi_sim+eng',
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'qwen2.5vl:7b',
  byokEnabled: false,
  byokEndpointUrl: '',
  byokModel: 'gpt-4o-mini',
  byokApiKeyTargetKey: null
}

/**
 * Canonical BYOK API key binding tuple: `(protocol, host, port, pathname)`.
 * Changing the BYOK endpoint invalidates/refuses any API key saved for another target.
 */
export function normalizeByokTargetKey(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    const protocol = parsed.protocol.toLowerCase()
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (!host) return null
    const defaultPort = protocol === 'https:' ? '443' : protocol === 'http:' ? '80' : ''
    const port = parsed.port || defaultPort
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/'
    return JSON.stringify([protocol, host, port, pathname])
  } catch {
    return null
  }
}

export interface OcrServiceOptions {
  securityDir: string
  safeStorage?: SafeStorageLike | null
  byokSession?: ElectronSessionLike | null
  initialProxyConfig?: ProxyConfig
  nowProvider?: () => Date
  dnsLookup?: DnsLookupFn
  execFileImpl?: ExecFileFn
  ollamaRequestImpl?: OllamaRequestFn
  unlinkFileImpl?: (filePath: string) => void
}

// ---------------------------------------------------------------------------
// Image Header Dimension Parser (PNG, JPEG, BMP, WebP — Zero external deps)
// ---------------------------------------------------------------------------

export function parseImageDimensions(
  buf: Buffer,
  ext: string
): { width: number; height: number } | null {
  const lowerExt = ext.toLowerCase()

  // PNG: 8-byte signature + IHDR chunk (width at 16..19, height at 20..23 big-endian)
  if (
    lowerExt === '.png' ||
    (buf.length >= 24 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47)
  ) {
    if (buf.length < 24) return null
    const width = buf.readUInt32BE(16)
    const height = buf.readUInt32BE(20)
    return { width, height }
  }

  // BMP: 'BM' + DIB header (width at 18..21 int32 LE, height at 22..25 int32 LE)
  if (lowerExt === '.bmp' || (buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4d)) {
    if (buf.length < 26) return null
    const width = Math.abs(buf.readInt32LE(18))
    const height = Math.abs(buf.readInt32LE(22))
    return { width, height }
  }

  // JPEG: scan SOF0/SOF1/SOF2/SOF3 markers (0xFFC0..0xFFC3, 0xFFC5..0xFFC7, 0xFFC9..0xFFCB, 0xFFCD..0xFFCF)
  if (
    lowerExt === '.jpg' ||
    lowerExt === '.jpeg' ||
    (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8)
  ) {
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null
    let offset = 2
    while (offset + 4 <= buf.length) {
      if (buf[offset] !== 0xff) {
        offset += 1
        continue
      }
      while (offset < buf.length && buf[offset] === 0xff) {
        offset += 1
      }
      if (offset >= buf.length) break
      const marker = buf[offset]
      offset += 1

      if (marker === 0xd9 || marker === 0xda) break // EOI / SOS
      if (marker >= 0xd0 && marker <= 0xd8) continue // standalone RST/SOI
      if (offset + 2 > buf.length) break
      const segLen = buf.readUInt16BE(offset)
      if (segLen < 2 || offset + segLen > buf.length) break

      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      if (isSof && offset + 7 <= buf.length) {
        const height = buf.readUInt16BE(offset + 3)
        const width = buf.readUInt16BE(offset + 5)
        return { width, height }
      }
      offset += segLen
    }
    return null
  }

  // WebP: RIFF....WEBP (VP8 / VP8L / VP8X)
  if (
    lowerExt === '.webp' ||
    (buf.length >= 30 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP')
  ) {
    if (buf.length < 30) return null
    const chunk = buf.subarray(12, 16).toString('ascii')
    if (chunk === 'VP8X') {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
      return { width, height }
    }
    if (chunk === 'VP8L' && buf[20] === 0x2f) {
      const bits = buf.readUInt32LE(21)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      return { width, height }
    }
    if (chunk === 'VP8 ') {
      const width = buf.readUInt16LE(26) & 0x3fff
      const height = buf.readUInt16LE(28) & 0x3fff
      return { width, height }
    }
    return null
  }

  return null
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  options: {
    shell: false
    windowsHide: boolean
    timeout: number
    maxBuffer: number
    env: NodeJS.ProcessEnv
    signal?: AbortSignal
    stdinBuffer?: Buffer
  }
): Promise<{ stdout: string; stderr: string }> {
  const { stdinBuffer, ...execOpts } = options
  return new Promise((resolve, reject) => {
    const child = nodeExecFile(file, [...args], execOpts, (err, stdout, stderr) => {
      if (err) {
        reject(err)
        return
      }
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
    if (stdinBuffer && child.stdin) {
      child.stdin.on('error', () => undefined)
      child.stdin.end(stdinBuffer)
    }
  })
}

function defaultOllamaLoopbackRequest(
  url: URL,
  bodyJson: string,
  signal?: AbortSignal
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname === 'localhost' ? '127.0.0.1' : url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port ? Number.parseInt(url.port, 10) : 80,
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(bodyJson, 'utf8')
        },
        timeout: 45_000,
        signal
      },
      (res) => {
        const chunks: Buffer[] = []
        let total = 0
        res.on('data', (chunk: Buffer) => {
          total += chunk.length
          if (total > 4 * 1024 * 1024) {
            req.destroy(new Error('Ollama response exceeded 4 MiB cap'))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8')
          })
        })
      }
    )
    req.on('error', reject)
    req.on('timeout', () => {
      req.destroy(new Error('Ollama local request timed out'))
    })
    req.write(bodyJson)
    req.end()
  })
}

export function validateStrictLoopbackOllamaUrl(rawUrl: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new OcrServiceError('VALIDATION_ERROR', `Invalid Ollama base URL: ${rawUrl}`)
  }
  if (parsed.protocol !== 'http:') {
    throw new OcrServiceError(
      'SSRF_BLOCKED',
      `Local Ollama endpoint must use http:// loopback (got "${parsed.protocol}")`
    )
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new OcrServiceError('SSRF_BLOCKED', 'Credentials in Ollama URL are forbidden')
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new OcrServiceError(
      'SSRF_BLOCKED',
      `Ollama local mode strictly forbids non-loopback host "${parsed.hostname}" (only 127.0.0.1 / localhost / ::1 allowed)`
    )
  }
  return parsed
}

function buildCleanOfflineTesseractEnv(): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {}
  const allowKeys = [
    'PATH',
    'Path',
    'SYSTEMROOT',
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'TESSDATA_PREFIX',
    'HOME',
    'USERPROFILE',
    'LANG',
    'LC_ALL'
  ]
  for (const key of allowKeys) {
    if (process.env[key] !== undefined) {
      clean[key] = process.env[key]
    }
  }
  return clean
}

function atomicWriteFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp.${crypto.randomUUID()}`
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 })
    const fd = fs.openSync(tmpPath, 'r+')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmpPath, filePath)
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath)
      } catch {
        // ignore
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Offline OCR + Optional Loopback Ollama / Isolated BYOK Service
// ---------------------------------------------------------------------------

export class OcrService {
  private readonly securityDir: string
  private readonly configPath: string
  private readonly byokKeyPath: string
  private readonly safeStorage: SafeStorageLike | null
  private readonly byokSession: ElectronSessionLike | null
  private readonly nowProvider: () => Date
  private readonly dnsLookup: DnsLookupFn
  private readonly execFileImpl: ExecFileFn
  private readonly ollamaRequestImpl: OllamaRequestFn
  private readonly unlinkFileImpl: (filePath: string) => void

  private config: PersistedOcrConfig
  private configVersion = 0
  private proxyConfig: ProxyConfig
  private proxyBlocked = false
  private readonly activeControllers = new Set<AbortController>()

  /**
   * Review Focus #5 / AI Redline: IMMEDIATELY abort all in-flight OCR requests
   * (Tesseract child process, local Ollama HTTP request, and BYOK external multimodal fetch)
   * the instant the device locks or enters system sleep.
   */
  public abortAllInFlight(): number {
    let aborted = 0
    for (const controller of Array.from(this.activeControllers)) {
      if (!controller.signal.aborted) {
        controller.abort(new Error('OCR_ABORTED_ON_LOCK'))
        aborted += 1
      }
      this.activeControllers.delete(controller)
    }
    return aborted
  }

  public getActiveInFlightCount(): number {
    return this.activeControllers.size
  }

  constructor(options: OcrServiceOptions) {
    this.securityDir = options.securityDir
    this.configPath = path.join(this.securityDir, 'ocr-config.json')
    this.byokKeyPath = path.join(this.securityDir, 'ocr-byok.bin')
    this.safeStorage = options.safeStorage ?? null
    this.byokSession = options.byokSession ?? null
    this.proxyConfig = options.initialProxyConfig
      ? { ...options.initialProxyConfig }
      : { ...DEFAULT_APP_SETTINGS.proxy }
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.dnsLookup = options.dnsLookup ?? defaultDnsLookup
    this.execFileImpl = options.execFileImpl ?? defaultExecFile
    this.ollamaRequestImpl = options.ollamaRequestImpl ?? defaultOllamaLoopbackRequest
    this.unlinkFileImpl = options.unlinkFileImpl ?? ((p) => fs.unlinkSync(p))
    this.config = this.loadConfigFromDisk()
  }

  private loadConfigFromDisk(): PersistedOcrConfig {
    if (!fs.existsSync(this.configPath)) {
      return { ...DEFAULT_PERSISTED_OCR_CONFIG }
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as Partial<PersistedOcrConfig>
      return {
        engineMode:
          raw.engineMode === 'local_tesseract' ||
          raw.engineMode === 'ollama_local' ||
          raw.engineMode === 'byok_multimodal'
            ? raw.engineMode
            : DEFAULT_PERSISTED_OCR_CONFIG.engineMode,
        tesseractPath: typeof raw.tesseractPath === 'string' && raw.tesseractPath.trim() ? raw.tesseractPath.trim() : null,
        tesseractLang:
          typeof raw.tesseractLang === 'string' && isValidTesseractLang(raw.tesseractLang.trim())
            ? raw.tesseractLang.trim()
            : DEFAULT_PERSISTED_OCR_CONFIG.tesseractLang,
        ollamaBaseUrl:
          typeof raw.ollamaBaseUrl === 'string' && raw.ollamaBaseUrl.trim()
            ? raw.ollamaBaseUrl.trim()
            : DEFAULT_PERSISTED_OCR_CONFIG.ollamaBaseUrl,
        ollamaModel:
          typeof raw.ollamaModel === 'string' && raw.ollamaModel.trim()
            ? raw.ollamaModel.trim()
            : DEFAULT_PERSISTED_OCR_CONFIG.ollamaModel,
        byokEnabled: raw.byokEnabled === true,
        byokEndpointUrl: typeof raw.byokEndpointUrl === 'string' ? raw.byokEndpointUrl.trim() : '',
        byokModel:
          typeof raw.byokModel === 'string' && raw.byokModel.trim()
            ? raw.byokModel.trim()
            : DEFAULT_PERSISTED_OCR_CONFIG.byokModel,
        byokApiKeyTargetKey:
          typeof raw.byokApiKeyTargetKey === 'string' && raw.byokApiKeyTargetKey.trim().length > 0
            ? raw.byokApiKeyTargetKey.trim()
            : null
      }
    } catch {
      return { ...DEFAULT_PERSISTED_OCR_CONFIG }
    }
  }

  private isSafeStorageAvailable(): boolean {
    return isSafeStorageAvailableSync(this.safeStorage)
  }

  private hasPersistedByokKey(): boolean {
    return fs.existsSync(this.byokKeyPath) && fs.statSync(this.byokKeyPath).size > 0
  }

  private persistByokApiKey(plainApiKey: string, boundTargetKey: string | null): void {
    if (!this.isSafeStorageAvailable() || !this.safeStorage) {
      throw new OcrServiceError(
        'SAFE_STORAGE_UNAVAILABLE',
        'OS safeStorage encryption is unavailable; refusing to persist BYOK API key in plaintext'
      )
    }
    if (!boundTargetKey) {
      throw new OcrServiceError(
        'VALIDATION_ERROR',
        'Saving a BYOK API key requires a valid HTTPS BYOK endpoint URL'
      )
    }
    // P0-02-B-1: Bind `{ apiKey, boundTargetKey }` atomically inside the single safeStorage-encrypted payload
    // so a crash between secret write and ocr-config.json write can NEVER send a key to the wrong endpoint.
    const envelope = JSON.stringify({
      v: 2,
      apiKey: plainApiKey,
      boundTargetKey
    })
    const encrypted = safeStorageEncryptSync(this.safeStorage, envelope)
    atomicWriteFile(this.byokKeyPath, encrypted.toString('base64'))
  }

  private clearByokApiKey(): void {
    if (!fs.existsSync(this.byokKeyPath)) return
    try {
      this.unlinkFileImpl(this.byokKeyPath)
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : ''
      if (code === 'ENOENT') return
      throw new OcrServiceError(
        'IO_ERROR',
        tShared(getAppLocale(), 'services:ocrKeyRemovalFailed', {
          error: err instanceof Error ? err.message : String(err)
        }),
        err
      )
    }
  }

  private inspectByokKeyState(expectedTargetKey?: string | null): {
    state: CredentialSecretState
    value: string | null
    boundTargetKey: string | null
    error: string | null
  } {
    if (!this.hasPersistedByokKey()) {
      return { state: 'unset', value: null, boundTargetKey: null, error: null }
    }
    if (!this.isSafeStorageAvailable() || !this.safeStorage) {
      return {
        state: 'unavailable',
        value: null,
        boundTargetKey: null,
        error: tShared(getAppLocale(), 'services:ocrStorageUnavailable')
      }
    }
    const b64 = fs.readFileSync(this.byokKeyPath, 'utf8').trim()
    if (!b64) {
      return { state: 'unset', value: null, boundTargetKey: null, error: null }
    }
    let decryptedRaw: string
    try {
      decryptedRaw = safeStorageDecryptSync(this.safeStorage, Buffer.from(b64, 'base64'))
    } catch {
      return {
        state: 'decryption_failed',
        value: null,
        boundTargetKey: null,
        error: tShared(getAppLocale(), 'services:ocrKeyUnreadable')
      }
    }

    let parsed: { v?: unknown; apiKey?: unknown; boundTargetKey?: unknown } | null = null
    try {
      const candidate = JSON.parse(decryptedRaw) as unknown
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsed = candidate as { v?: unknown; apiKey?: unknown; boundTargetKey?: unknown }
      }
    } catch {
      parsed = null
    }

    const apiKey =
      typeof parsed?.apiKey === 'string' && parsed.apiKey.trim().length > 0
        ? parsed.apiKey.trim()
        : null
    const boundTargetKey =
      typeof parsed?.boundTargetKey === 'string' && parsed.boundTargetKey.trim().length > 0
        ? parsed.boundTargetKey.trim()
        : null

    // Reject plain legacy raw-string payloads lacking boundTargetKey inside the encrypted payload
    if (!apiKey || !boundTargetKey) {
      return {
        state: 'reauth_required',
        value: null,
        boundTargetKey: null,
        error:
          tShared(getAppLocale(), 'services:ocrUnboundKey')
      }
    }

    const targetKey =
      expectedTargetKey !== undefined
        ? expectedTargetKey
        : normalizeByokTargetKey(this.config.byokEndpointUrl)

    if (!targetKey || boundTargetKey !== targetKey) {
      return {
        state: 'reauth_required',
        value: null,
        boundTargetKey,
        error:
          tShared(getAppLocale(), 'services:ocrChangedEndpoint')
      }
    }

    return { state: 'available', value: apiKey, boundTargetKey, error: null }
  }

  private readDecryptedByokApiKey(expectedTargetKey: string | null): string | null {
    const inspected = this.inspectByokKeyState(expectedTargetKey)
    if (inspected.state === 'unavailable' || inspected.state === 'decryption_failed') {
      throw new OcrServiceError(
        'SAFE_STORAGE_UNAVAILABLE',
        inspected.error ?? 'Cannot decrypt stored BYOK API key'
      )
    }
    if (inspected.state === 'reauth_required') {
      throw new OcrServiceError(
        'BYOK_NOT_CONFIGURED',
        inspected.error ?? 'BYOK API key requires re-authentication for the current endpoint'
      )
    }
    return inspected.value
  }

  public getSettings(): OcrSettingsRecord {
    const hasKeyFile = this.hasPersistedByokKey()
    const currentTargetKey = normalizeByokTargetKey(this.config.byokEndpointUrl)
    const inspected = this.inspectByokKeyState(currentTargetKey)
    const configTargetMismatch =
      hasKeyFile &&
      this.config.byokApiKeyTargetKey !== null &&
      (!currentTargetKey || this.config.byokApiKeyTargetKey !== currentTargetKey)

    if (
      inspected.state === 'reauth_required' ||
      (configTargetMismatch && inspected.state === 'available')
    ) {
      return {
        engineMode: this.config.engineMode,
        tesseractPath: this.config.tesseractPath,
        tesseractLang: this.config.tesseractLang,
        ollamaBaseUrl: this.config.ollamaBaseUrl,
        ollamaModel: this.config.ollamaModel,
        byokEnabled: this.config.byokEnabled,
        byokEndpointUrl: this.config.byokEndpointUrl,
        byokModel: this.config.byokModel,
        hasByokApiKey: false,
        safeStorageAvailable: this.isSafeStorageAvailable(),
        byokCredentialState: 'reauth_required',
        secretError:
          inspected.error ??
          tShared(getAppLocale(), 'services:ocrStaleKey')
      }
    }

    return {
      engineMode: this.config.engineMode,
      tesseractPath: this.config.tesseractPath,
      tesseractLang: this.config.tesseractLang,
      ollamaBaseUrl: this.config.ollamaBaseUrl,
      ollamaModel: this.config.ollamaModel,
      byokEnabled: this.config.byokEnabled,
      byokEndpointUrl: this.config.byokEndpointUrl,
      byokModel: this.config.byokModel,
      hasByokApiKey: inspected.state === 'available',
      safeStorageAvailable: this.isSafeStorageAvailable(),
      byokCredentialState: inspected.state,
      secretError: inspected.error
    }
  }

  public updateSettings(input: UpdateOcrSettingsInput): OcrSettingsRecord {
    const next: PersistedOcrConfig = { ...this.config }
    const prevBoundKey = this.config.byokApiKeyTargetKey

    if (input.engineMode !== undefined) {
      next.engineMode = input.engineMode
    }
    if (input.tesseractPath !== undefined) {
      next.tesseractPath =
        input.tesseractPath && input.tesseractPath.trim().length > 0
          ? input.tesseractPath.trim()
          : null
    }
    if (input.tesseractLang !== undefined) {
      const lang = input.tesseractLang.trim()
      if (!isValidTesseractLang(lang)) {
        throw new OcrServiceError('VALIDATION_ERROR', `Invalid Tesseract language code: ${lang}`)
      }
      next.tesseractLang = lang
    }
    if (input.ollamaBaseUrl !== undefined) {
      const validated = validateStrictLoopbackOllamaUrl(input.ollamaBaseUrl)
      next.ollamaBaseUrl = validated.origin
    }
    if (input.ollamaModel !== undefined) {
      const model = input.ollamaModel.trim()
      if (!model) {
        throw new OcrServiceError('VALIDATION_ERROR', 'Ollama model name cannot be empty')
      }
      next.ollamaModel = model
    }
    if (input.byokEnabled !== undefined) {
      next.byokEnabled = Boolean(input.byokEnabled)
    }
    if (input.byokEndpointUrl !== undefined) {
      const urlStr = input.byokEndpointUrl.trim()
      if (urlStr.length > 0) {
        let parsed: URL
        try {
          parsed = new URL(urlStr)
        } catch {
          throw new OcrServiceError('VALIDATION_ERROR', `Invalid BYOK endpoint URL: ${urlStr}`)
        }
        if (parsed.protocol !== 'https:') {
          throw new OcrServiceError('SSRF_BLOCKED', 'BYOK endpoint URL must use https://')
        }
        next.byokEndpointUrl = parsed.toString()
      } else {
        next.byokEndpointUrl = ''
      }
    }
    if (input.byokModel !== undefined) {
      next.byokModel = input.byokModel.trim() || DEFAULT_PERSISTED_OCR_CONFIG.byokModel
    }

    const nextTargetKey = normalizeByokTargetKey(next.byokEndpointUrl)
    const endpointChanged =
      input.byokEndpointUrl !== undefined &&
      (prevBoundKey !== nextTargetKey ||
        normalizeByokTargetKey(this.config.byokEndpointUrl) !== nextTargetKey)

    if (input.clearByokApiKey) {
      this.clearByokApiKey()
      next.byokApiKeyTargetKey = null
    } else if (typeof input.byokApiKey === 'string' && input.byokApiKey.trim().length > 0) {
      this.persistByokApiKey(input.byokApiKey.trim(), nextTargetKey)
      next.byokApiKeyTargetKey = nextTargetKey
    } else if (
      endpointChanged ||
      (this.hasPersistedByokKey() &&
        (prevBoundKey === null || this.inspectByokKeyState(nextTargetKey).state === 'reauth_required'))
    ) {
      // P0-02-B: Clear old/unbound key whenever endpoint changes or a legacy/mismatched key exists.
      // Any deletion failure throws IO_ERROR and aborts BEFORE persisting the new endpoint config!
      this.clearByokApiKey()
      next.byokApiKeyTargetKey = null
    }

    this.config = next
    this.configVersion += 1
    atomicWriteFile(this.configPath, JSON.stringify(this.config, null, 2))
    return this.getSettings()
  }

  public setProxyOutageBlocked(blocked: boolean): void {
    this.proxyBlocked = blocked
  }

  public async updateProxyConfig(proxyConfig: ProxyConfig): Promise<void> {
    this.proxyConfig = { ...proxyConfig }
    if (!this.byokSession) {
      this.proxyBlocked = false
      return
    }
    try {
      const electronProxy = toElectronProxyConfig(proxyConfig)
      await this.byokSession.closeAllConnections()
      await this.byokSession.setProxy(electronProxy)
      this.proxyBlocked = false
    } catch (err) {
      this.proxyBlocked = true
      throw new OcrServiceError(
        'PROXY_UNREACHABLE',
        tShared(getAppLocale(), 'services:ocrProxyFailed', { error: err instanceof Error ? err.message : String(err) }),
        err
      )
    }
  }

  private validateAndReadImage(filePath: string): {
    buffer: Buffer
    ext: string
    mimeType: string
    width: number
    height: number
  } {
    const resolved = path.resolve(filePath)
    const ext = path.extname(resolved).toLowerCase()
    if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
      throw new OcrServiceError(
        'VALIDATION_ERROR',
        `Unsupported image format "${ext}"; allowed formats: .png, .jpg, .jpeg, .webp, .bmp`
      )
    }
    if (!fs.existsSync(resolved)) {
      throw new OcrServiceError('IO_ERROR', `Image file not found: ${resolved}`)
    }
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) {
      throw new OcrServiceError('VALIDATION_ERROR', 'OCR target path must be a regular file')
    }
    if (stat.size <= 0 || stat.size > MAX_OCR_IMAGE_BYTES) {
      throw new OcrServiceError(
        'VALIDATION_ERROR',
        `Image file size (${stat.size} bytes) must be between 1 byte and ${MAX_OCR_IMAGE_BYTES} bytes (10 MiB)`
      )
    }

    const buffer = fs.readFileSync(resolved)
    const dims = parseImageDimensions(buffer, ext)
    if (!dims || dims.width <= 0 || dims.height <= 0) {
      throw new OcrServiceError(
        'VALIDATION_ERROR',
        'Could not parse valid image dimensions from file header'
      )
    }
    if (dims.width > MAX_OCR_IMAGE_DIMENSION || dims.height > MAX_OCR_IMAGE_DIMENSION) {
      throw new OcrServiceError(
        'VALIDATION_ERROR',
        `Image dimensions (${dims.width}x${dims.height}) exceed ${MAX_OCR_IMAGE_DIMENSION}x${MAX_OCR_IMAGE_DIMENSION} limit`
      )
    }

    const mimeType =
      ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : ext === '.bmp'
            ? 'image/bmp'
            : 'image/jpeg'

    return { buffer, ext, mimeType, width: dims.width, height: dims.height }
  }

  private resolveTesseractBinary(): string | null {
    if (this.config.tesseractPath) {
      return fs.existsSync(this.config.tesseractPath) ? this.config.tesseractPath : null
    }
    if (process.platform === 'win32') {
      for (const candidate of getStandardWindowsTesseractCandidates()) {
        if (fs.existsSync(candidate)) {
          return candidate
        }
      }
    }
    return 'tesseract'
  }

  public async parseImageFile(input: {
    filePath: string
    engineModeOverride?: OcrEngineMode
    userConfirmedExternalSend?: boolean
    signal?: AbortSignal
  }): Promise<OcrParseResult> {
    const controller = new AbortController()
    this.activeControllers.add(controller)
    const onExternalAbort = () => {
      if (!controller.signal.aborted) {
        controller.abort(input.signal?.reason ?? new Error('OCR_ABORTED'))
      }
    }
    if (input.signal) {
      if (input.signal.aborted) {
        onExternalAbort()
      } else {
        input.signal.addEventListener('abort', onExternalAbort, { once: true })
      }
    }

    try {
      return await this.parseImageFileInternal(input, controller.signal)
    } finally {
      this.activeControllers.delete(controller)
      if (input.signal) {
        input.signal.removeEventListener('abort', onExternalAbort)
      }
    }
  }

  private async parseImageFileInternal(
    input: {
      filePath: string
      engineModeOverride?: OcrEngineMode
      userConfirmedExternalSend?: boolean
      signal?: AbortSignal
    },
    effectiveSignal: AbortSignal
  ): Promise<OcrParseResult> {
    if (effectiveSignal.aborted) {
      throw new OcrServiceError('IO_ERROR', 'OCR request aborted before execution')
    }
    const mode: OcrEngineMode = input.engineModeOverride ?? this.config.engineMode
    const img = this.validateAndReadImage(input.filePath)
    const todayIso = this.nowProvider().toISOString().slice(0, 10)

    if (mode === 'local_tesseract') {
      const bin = this.resolveTesseractBinary()
      if (!bin) {
        return {
          engineUsed: 'local_tesseract',
          status: 'unavailable',
          message:
            tShared(getAppLocale(), 'services:ocrTesseractRequired'),
          imageWidth: img.width,
          imageHeight: img.height,
          rawTextPreview: '',
          candidates: [],
          csvTextForPreview: '',
          externalHostUsed: null
        }
      }

      const lang = this.config.tesseractLang.trim()
      if (!isValidTesseractLang(lang)) {
        throw new OcrServiceError('VALIDATION_ERROR', `Invalid Tesseract language code: ${lang}`)
      }
      const staged = prepareTesseractImagePath(
        path.resolve(input.filePath),
        img.buffer,
        img.ext,
        process.platform,
        os.tmpdir(),
        path.join(this.securityDir, '.ocr-staging')
      )
      try {
        const { stdout } = await this.execFileImpl(
          bin,
          [staged.targetPath, 'stdout', '-l', lang],
          {
            shell: false,
            windowsHide: true,
            timeout: TESSERACT_TIMEOUT_MS,
            maxBuffer: 4 * 1024 * 1024,
            env: buildCleanOfflineTesseractEnv(),
            signal: effectiveSignal,
            ...(staged.stdinBuffer ? { stdinBuffer: staged.stdinBuffer } : {})
          }
        )
        const parsed = parseOcrTextToCandidates(stdout, todayIso)
        return {
          engineUsed: 'local_tesseract',
          status: 'ok',
          message:
            parsed.candidates.length > 0
              ? tShared(getAppLocale(), 'services:ocrTesseractResults', { records: parsed.candidates.length })
              : tShared(getAppLocale(), 'services:ocrTesseractNoMatch'),
          imageWidth: img.width,
          imageHeight: img.height,
          rawTextPreview: stdout.slice(0, 4000),
          candidates: parsed.candidates,
          csvTextForPreview: parsed.csvTextForPreview,
          externalHostUsed: null
        }
      } catch (err) {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code)
            : ''
        if (code === 'ENOENT') {
          return {
            engineUsed: 'local_tesseract',
            status: 'unavailable',
            message:
              tShared(getAppLocale(), 'services:ocrTesseractMissing'),
            imageWidth: img.width,
            imageHeight: img.height,
            rawTextPreview: '',
            candidates: [],
            csvTextForPreview: '',
            externalHostUsed: null
          }
        }
        return {
          engineUsed: 'local_tesseract',
          status: 'error',
          message: tShared(getAppLocale(), 'services:ocrTesseractFailed', {
            error: err instanceof Error ? err.message : String(err)
          }),
          imageWidth: img.width,
          imageHeight: img.height,
          rawTextPreview: '',
          candidates: [],
          csvTextForPreview: '',
          externalHostUsed: null
        }
      } finally {
        staged.cleanup()
      }
    }

    if (mode === 'ollama_local') {
      const baseUrl = validateStrictLoopbackOllamaUrl(this.config.ollamaBaseUrl)
      const endpoint = new URL('/api/generate', baseUrl)
      const prompt =
        'Extract brokerage holdings or trade rows from this screenshot. Output one plain text line per security with: symbol name quantity price amount currency (no markdown).'
      const payload = JSON.stringify({
        model: this.config.ollamaModel,
        prompt,
        images: [img.buffer.toString('base64')],
        stream: false
      })

      try {
        const res = await this.ollamaRequestImpl(endpoint, payload, effectiveSignal)
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return {
            engineUsed: 'ollama_local',
            status: 'error',
            message: tShared(getAppLocale(), 'services:ocrOllamaHttp', { status: res.statusCode }),
            imageWidth: img.width,
            imageHeight: img.height,
            rawTextPreview: '',
            candidates: [],
            csvTextForPreview: '',
            externalHostUsed: null
          }
        }
        const json = JSON.parse(res.body) as { response?: string }
        const text = typeof json.response === 'string' ? json.response : ''
        const parsed = parseOcrTextToCandidates(text, todayIso)
        return {
          engineUsed: 'ollama_local',
          status: 'ok',
          message: tShared(getAppLocale(), 'services:ocrOllamaResults', {
            model: this.config.ollamaModel,
            records: parsed.candidates.length
          }),
          imageWidth: img.width,
          imageHeight: img.height,
          rawTextPreview: text.slice(0, 4000),
          candidates: parsed.candidates,
          csvTextForPreview: parsed.csvTextForPreview,
          externalHostUsed: null
        }
      } catch (err) {
        return {
          engineUsed: 'ollama_local',
          status: 'unavailable',
          message: tShared(getAppLocale(), 'services:ocrOllamaOffline', {
            origin: baseUrl.origin,
            error: err instanceof Error ? err.message : String(err)
          }),
          imageWidth: img.width,
          imageHeight: img.height,
          rawTextPreview: '',
          candidates: [],
          csvTextForPreview: '',
          externalHostUsed: null
        }
      }
    }

    // Mode: 'byok_multimodal' (Explicit opt-in + per-send user confirmation + isolated persist:byok-ai session)
    if (!this.config.byokEnabled) {
      throw new OcrServiceError(
        'EXTERNAL_CONFIRM_REQUIRED',
        'BYOK multimodal OCR is disabled in settings; enable it explicitly before use'
      )
    }
    if (input.userConfirmedExternalSend !== true) {
      throw new OcrServiceError(
        'EXTERNAL_CONFIRM_REQUIRED',
        'Explicit user confirmation (userConfirmedExternalSend=true) is required before sending any screenshot to an external BYOK API'
      )
    }
    if (!this.config.byokEndpointUrl) {
      throw new OcrServiceError('BYOK_NOT_CONFIGURED', 'BYOK endpoint URL is not configured')
    }
    if (!this.byokSession) {
      throw new OcrServiceError('BYOK_NOT_CONFIGURED', 'Isolated persist:byok-ai session is unavailable')
    }

    if (this.proxyBlocked) {
      throw new OcrServiceError(
        'PROXY_UNREACHABLE',
        tShared(getAppLocale(), 'services:ocrProxyBlocked')
      )
    }

    // P0-02-A: Snapshot `(configVersion, endpointUrl, model, apiKey)` BEFORE async DNS lookup
    // and re-verify `configVersion` right before network fetch so mid-flight config changes abort cleanly.
    const startConfigVersion = this.configVersion
    const endpointUrlSnapshot = this.config.byokEndpointUrl
    const modelSnapshot = this.config.byokModel
    const boundTargetKeySnapshot = this.config.byokApiKeyTargetKey
    const currentTargetKey = normalizeByokTargetKey(endpointUrlSnapshot)
    if (
      !currentTargetKey ||
      !boundTargetKeySnapshot ||
      boundTargetKeySnapshot !== currentTargetKey
    ) {
      throw new OcrServiceError(
        'BYOK_NOT_CONFIGURED',
        'BYOK API key is not bound to the current endpoint; re-enter API key after changing endpoint URL'
      )
    }

    const apiKeySnapshot = this.readDecryptedByokApiKey(currentTargetKey)
    if (!apiKeySnapshot) {
      throw new OcrServiceError('BYOK_NOT_CONFIGURED', 'BYOK API key is not configured')
    }

    const validatedUrl = await validateSafeCustomFeedUrl(endpointUrlSnapshot, {
      proxyMode: this.proxyConfig.mode,
      dnsLookup: this.dnsLookup,
      approvedCustomProxyHosts: new Set([new URL(endpointUrlSnapshot).hostname.toLowerCase()])
    })

    // Mandatory post-DNS re-check right before network fetch
    if (effectiveSignal.aborted) {
      throw new OcrServiceError('IO_ERROR', 'OCR request aborted before external fetch')
    }
    if (
      this.proxyBlocked ||
      this.configVersion !== startConfigVersion ||
      !this.config.byokEnabled ||
      this.config.byokEndpointUrl !== endpointUrlSnapshot ||
      this.config.byokApiKeyTargetKey !== boundTargetKeySnapshot
    ) {
      throw new OcrServiceError(
        'BYOK_NOT_CONFIGURED',
        'BYOK configuration changed during request preparation; aborted to prevent credential mismatch'
      )
    }

    const dataUri = `data:${img.mimeType};base64,${img.buffer.toString('base64')}`
    const body = JSON.stringify({
      model: modelSnapshot,
      temperature: 0,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Extract holdings or transaction rows from this brokerage screenshot. Output one plain text line per row: symbol name quantity price amount currency.'
            },
            {
              type: 'image_url',
              image_url: { url: dataUri }
            }
          ]
        }
      ]
    })

    const response = await this.byokSession.fetch(validatedUrl.url.toString(), {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKeySnapshot}`
      },
      body,
      signal: effectiveSignal
    })

    if (response.status < 200 || response.status >= 300) {
      return {
        engineUsed: 'byok_multimodal',
        status: 'error',
        message: tShared(getAppLocale(), 'services:ocrByokHttp', {
          host: validatedUrl.url.hostname,
          status: response.status
        }),
        imageWidth: img.width,
        imageHeight: img.height,
        rawTextPreview: '',
        candidates: [],
        csvTextForPreview: '',
        externalHostUsed: validatedUrl.url.hostname
      }
    }

    const resJson = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>
      output_text?: string
    }
    const extractedText =
      resJson.choices?.[0]?.message?.content ??
      (typeof resJson.output_text === 'string' ? resJson.output_text : '')

    const parsed = parseOcrTextToCandidates(extractedText, todayIso)
    return {
      engineUsed: 'byok_multimodal',
      status: 'ok',
      message: tShared(getAppLocale(), 'services:ocrByokResults', {
        host: validatedUrl.url.hostname,
        records: parsed.candidates.length
      }),
      imageWidth: img.width,
      imageHeight: img.height,
      rawTextPreview: extractedText.slice(0, 4000),
      candidates: parsed.candidates,
      csvTextForPreview: parsed.csvTextForPreview,
      externalHostUsed: validatedUrl.url.hostname
    }
  }
}
