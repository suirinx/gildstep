import { APP_VERSION, PROJECT_USER_AGENT } from '../appVersion'
import { getAppLocale, tShared } from '../../shared/i18n/core'
import type { GithubUpdateCheckResult } from '../../shared/types/domain'
import type { CheckGithubUpdateInput } from '../../shared/types/ipc'

export const GITHUB_RELEASES_LATEST_URL =
  'https://api.github.com/repos/suirinx/gildstep/releases/latest' as const
export const GITHUB_RELEASE_DOWNLOAD_PATH_PREFIX = '/suirinx/gildstep/releases/download/' as const
export const UPDATE_CHECK_USER_AGENT = PROJECT_USER_AGENT
export const UPDATE_CHECK_SESSION_PARTITION = 'persist:market-intel' as const
export const UPDATE_CHECK_ALLOWED_HOSTS: ReadonlySet<string> = new Set(['api.github.com'])
export const UPDATE_CHECK_TIMEOUT_MS = 8_000
export const UPDATE_CHECK_MAX_BODY_BYTES = 256 * 1024
export const UPDATE_CHECK_CACHE_TTL_MS = 10 * 60 * 1000
export const UPDATE_CHECK_MAX_REDIRECTS = 3
export const RELEASE_NOTES_SUMMARY_MAX_CHARS = 600

export interface UpdateCheckFetchRequest {
  url: string
  headers: Record<string, string>
  timeoutMs: number
  maxBodyBytes: number
  allowedHosts: ReadonlySet<string>
  signal: AbortSignal
}

export interface UpdateCheckFetchResponse {
  status: number
  /** The URL that actually produced the body (after any redirects). Re-validated against the allowlist. */
  finalUrl: string
  bodyText: string
}

/** Injectable transport. Must perform a single read-only GET; never downloads or executes release assets. */
export type UpdateCheckFetchJson = (request: UpdateCheckFetchRequest) => Promise<UpdateCheckFetchResponse>

export interface UpdateCheckServiceOptions {
  labBuild?: boolean
  /** Injectable transport (tests). Takes precedence over `getSession`. */
  fetchJson?: UpdateCheckFetchJson
  /** Production transport: isolated `persist:market-intel` Electron session. */
  getSession?: () => UpdateCheckSessionLike
  getCurrentVersion?: () => string
  platform?: NodeJS.Platform
  arch?: string
  now?: () => Date
}

export interface UpdateCheckService {
  checkForUpdate(input?: CheckGithubUpdateInput): Promise<GithubUpdateCheckResult>
}

class UpdateCheckError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UpdateCheckError'
  }
}

// ---------------------------------------------------------------------------
// Semantic version helpers
// ---------------------------------------------------------------------------

export interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

export function cleanVersionString(raw: string): string {
  return raw.trim().replace(/^[vV](?=\d)/, '')
}

export function parseSemver(raw: string): ParsedSemver | null {
  if (typeof raw !== 'string') return null
  const cleaned = cleanVersionString(raw)
  if (cleaned.length === 0 || cleaned.length > 64) return null
  const m = SEMVER_RE.exec(cleaned)
  if (!m) return null
  const major = Number(m[1])
  const minor = Number(m[2])
  const patch = Number(m[3])
  if (![major, minor, patch].every((n) => Number.isSafeInteger(n))) return null
  return { major, minor, patch, prerelease: m[4] ? m[4].split('.') : [] }
}

/** Returns >0 when a > b, <0 when a < b, 0 when equal (build metadata ignored, prerelease < release). */
export function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const len = Math.max(a.prerelease.length, b.prerelease.length)
  for (let i = 0; i < len; i += 1) {
    const x = a.prerelease[i]
    const y = b.prerelease[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xNum = /^\d+$/.test(x)
    const yNum = /^\d+$/.test(y)
    if (xNum && yNum) {
      const diff = Number(x) - Number(y)
      if (diff !== 0) return diff
    } else if (xNum) {
      return -1
    } else if (yNum) {
      return 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

// ---------------------------------------------------------------------------
// Payload sanitation
// ---------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g

function cleanText(raw: unknown, maxChars: number): string | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS_RE, '').trim()
  if (cleaned.length === 0) return null
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1).trimEnd()}…` : cleaned
}

export function summarizeReleaseNotes(body: unknown): string | null {
  if (typeof body !== 'string') return null
  const normalized = body
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_CHARS_RE, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .split(/\n(?:---|### Included Artifacts)/, 1)[0]
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*/g, '')
    .replace(/\n{3,}/g, '\n\n')
  return cleanText(normalized, RELEASE_NOTES_SUMMARY_MAX_CHARS)
}

/** Only `https://github.com/...` URLs without credentials or custom ports are surfaced to the UI. */
export function sanitizeReleaseUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:') return null
    if (u.hostname.toLowerCase() !== 'github.com') return null
    if (u.username || u.password || (u.port && u.port !== '443')) return null
    if (!u.pathname.startsWith('/suirinx/gildstep/releases/tag/')) return null
    return u.toString()
  } catch {
    return null
  }
}

const EXPLICIT_PORT_RE = /^https:\/\/[^/?#]*:\d+(?:[/?#]|$)/i
// eslint-disable-next-line no-control-regex
const URL_FORBIDDEN_CHARS_RE = /[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\\]/
const SAFE_ASSET_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/
const INSTALLER_ASSET_NAME_RE = /^Gildstep-Setup-[A-Za-z0-9._-]+\.exe$/i
const PORTABLE_ASSET_NAME_RE = /^Gildstep-[A-Za-z0-9._-]+-portable\.exe$/i
const MAC_DMG_ASSET_NAME_RE = /^Gildstep(?:Lab)?-[A-Za-z0-9._-]+-mac-(?:arm64|x64)\.dmg$/i

/**
 * Strictly validates a GitHub Release asset `browser_download_url`:
 * HTTPS only, host `github.com`, no credentials, no explicit/custom ports,
 * and path starting with `/suirinx/gildstep/releases/download/`.
 */
export function sanitizeReleaseAssetUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 2048) return null
  if (URL_FORBIDDEN_CHARS_RE.test(trimmed)) return null
  if (EXPLICIT_PORT_RE.test(trimmed)) return null
  try {
    const u = new URL(trimmed)
    if (u.protocol !== 'https:') return null
    if (u.hostname.toLowerCase() !== 'github.com') return null
    if (u.username || u.password || u.port !== '') return null
    if (!u.pathname.startsWith(GITHUB_RELEASE_DOWNLOAD_PATH_PREFIX)) return null
    if (u.pathname.length <= GITHUB_RELEASE_DOWNLOAD_PATH_PREFIX.length) return null
    const segments = u.pathname.split('/')
    for (const seg of segments) {
      const decoded = decodeURIComponent(seg)
      if (
        seg === '..' ||
        seg === '.' ||
        decoded === '..' ||
        decoded === '.' ||
        decoded.includes('/') ||
        decoded.includes('\\')
      ) {
        return null
      }
    }
    return u.toString()
  } catch {
    return null
  }
}

export function releaseFileUrl(version: string, name: string): string {
  return `https://github.com${GITHUB_RELEASE_DOWNLOAD_PATH_PREFIX}v${version}/${name}`
}

export interface ParsedReleaseAssets {
  installerAssetName: string | null
  installerAssetUrl: string | null
  portableAssetName: string | null
  portableAssetUrl: string | null
  sha256SumsUrl: string | null
}

export function parseReleaseAssets(
  rawAssets: unknown,
  version?: string,
  labBuild = false,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): ParsedReleaseAssets {
  const result: ParsedReleaseAssets = {
    installerAssetName: null,
    installerAssetUrl: null,
    portableAssetName: null,
    portableAssetUrl: null,
    sha256SumsUrl: null
  }
  if (!Array.isArray(rawAssets)) return result

  const isMac = platform === 'darwin'
  const macArch = arch === 'arm64' ? 'arm64' : 'x64'

  for (const item of rawAssets) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const asset = item as Record<string, unknown>
    if (typeof asset.name !== 'string') continue
    const name = asset.name.trim()
    if (!SAFE_ASSET_NAME_RE.test(name) || name.includes('..')) continue
    const downloadUrl = sanitizeReleaseAssetUrl(asset.browser_download_url)
    if (!downloadUrl) continue

    const prefix = labBuild ? 'GildstepLab' : 'Gildstep'
    if (version && downloadUrl !== releaseFileUrl(version, name)) continue
    const installer = isMac
      ? version
        ? name === `${prefix}-${version}-mac-${macArch}.dmg`
        : MAC_DMG_ASSET_NAME_RE.test(name) && name.toLowerCase().includes(`-mac-${macArch}.dmg`)
      : version
        ? name === `${prefix}-Setup-${version}.exe`
        : INSTALLER_ASSET_NAME_RE.test(name)
    const portable = isMac
      ? false
      : version
        ? name === `${prefix}-${version}-portable.exe`
        : PORTABLE_ASSET_NAME_RE.test(name)
    if (!result.installerAssetUrl && installer) {
      result.installerAssetName = name
      result.installerAssetUrl = downloadUrl
    } else if (!result.portableAssetUrl && portable) {
      result.portableAssetName = name
      result.portableAssetUrl = downloadUrl
    } else if (!result.sha256SumsUrl && name === 'SHA256SUMS.txt') {
      result.sha256SumsUrl = downloadUrl
    }
  }
  return result
}

function sanitizePublishedAt(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 64) return null
  const ms = Date.parse(raw)
  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

export function isAllowedUpdateUrl(raw: string, allowedHosts: ReadonlySet<string> = UPDATE_CHECK_ALLOWED_HOSTS): boolean {
  try {
    const u = new URL(raw)
    return (
      u.protocol === 'https:' &&
      allowedHosts.has(u.hostname.toLowerCase()) &&
      !u.username &&
      !u.password &&
      (u.port === '' || u.port === '443')
    )
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Default transport: isolated Electron session (`persist:market-intel`)
// ---------------------------------------------------------------------------

async function readBodyBounded(res: Response, maxBytes: number): Promise<string> {
  const declared = Number.parseInt(res.headers.get('content-length') ?? '', 10)
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateOversize'))
  }
  if (!res.body) {
    const text = await res.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateOversize'))
    }
    return text
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.byteLength
      if (total > maxBytes) {
        try {
          await reader.cancel()
        } catch {
          // ignore
        }
        throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateOversize'))
      }
      chunks.push(value)
    }
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8')
}

/** Minimal Electron `Session` surface (e.g. `session.fromPartition('persist:market-intel')`). */
export interface UpdateCheckSessionLike {
  fetch: (input: string, init?: RequestInit) => Promise<Response>
}

/**
 * Builds the default transport on top of an isolated Electron session (`persist:market-intel`).
 * Redirects are followed manually (max 3) and every hop is re-validated against the host allowlist.
 */
export function createElectronSessionFetchJson(
  getSession: () => UpdateCheckSessionLike | Promise<UpdateCheckSessionLike>
): UpdateCheckFetchJson {
  return async (request) => {
    const ses = await getSession()
    let currentUrl = request.url
    for (let hop = 0; hop <= UPDATE_CHECK_MAX_REDIRECTS; hop += 1) {
      if (!isAllowedUpdateUrl(currentUrl, request.allowedHosts)) {
        throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateRequestHost'))
      }
      const res = await ses.fetch(currentUrl, {
        method: 'GET',
        headers: request.headers,
        redirect: 'manual',
        credentials: 'omit',
        signal: request.signal
      } as RequestInit)
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location')
        if (!location) throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateRedirect', {
          status: res.status
        }))
        currentUrl = new URL(location, currentUrl).toString()
        continue
      }
      const finalUrl = res.url && res.url.length > 0 ? res.url : currentUrl
      if (!isAllowedUpdateUrl(finalUrl, request.allowedHosts)) {
        throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateResponseHost'))
      }
      const bodyText = await readBodyBounded(res, request.maxBodyBytes)
      return { status: res.status, finalUrl, bodyText }
    }
    throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateRedirectLimit'))
  }
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/**
 * Manual, read-only GitHub release check.
 * - Single GET to `api.github.com/repos/suirinx/gildstep/releases/latest` (host allowlisted, final URL re-validated),
 *   8 s timeout, 256 KB body cap, explicit User-Agent / Accept headers.
 * - Never downloads, opens or executes any release asset; only metadata is returned.
 * - Successful results are cached in memory for 10 minutes unless `force` is set; errors are not cached.
 */
export function createUpdateCheckService(options: UpdateCheckServiceOptions): UpdateCheckService {
  const fetchJson: UpdateCheckFetchJson =
    options.fetchJson ??
    createElectronSessionFetchJson(
      options.getSession ??
        (async () => {
          const { session } = await import('electron')
          return session.fromPartition(UPDATE_CHECK_SESSION_PARTITION)
        })
    )
  const nowProvider = options.now ?? (() => new Date())
  let cache: { atMs: number; result: GithubUpdateCheckResult } | null = null
  let inFlight: Promise<GithubUpdateCheckResult> | null = null

  const execute = async (): Promise<GithubUpdateCheckResult> => {
    const rawCurrent = String(
      (typeof options.getCurrentVersion === 'function'
        ? options.getCurrentVersion()
        : APP_VERSION) ?? ''
    ).trim()
    const currentVersion = cleanVersionString(rawCurrent) || APP_VERSION
    const base: GithubUpdateCheckResult = {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      releaseName: null,
      releaseUrl: null,
      publishedAt: null,
      releaseNotesSummary: null,
      checkedAt: nowProvider().toISOString(),
      status: 'offline_or_error',
      errorMessage: null,
      installerAssetName: null,
      installerAssetUrl: null,
      portableAssetName: null,
      portableAssetUrl: null,
      sha256SumsUrl: null
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('timeout')), UPDATE_CHECK_TIMEOUT_MS)
    try {
      if (!isAllowedUpdateUrl(GITHUB_RELEASES_LATEST_URL)) {
        throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateAddress'))
      }
      const response = await Promise.race([
        fetchJson({
          url: GITHUB_RELEASES_LATEST_URL,
          headers: {
            'User-Agent': UPDATE_CHECK_USER_AGENT,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28'
          },
          timeoutMs: UPDATE_CHECK_TIMEOUT_MS,
          maxBodyBytes: UPDATE_CHECK_MAX_BODY_BYTES,
          allowedHosts: UPDATE_CHECK_ALLOWED_HOSTS,
          signal: controller.signal
        }),
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener('abort', () =>
            reject(new UpdateCheckError(tShared(getAppLocale(), 'services:updateTimeout')))
          )
        })
      ])

      if (!response || typeof response.finalUrl !== 'string' || !isAllowedUpdateUrl(response.finalUrl)) {
        throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateResponseHost'))
      }
      if (typeof response.bodyText !== 'string') {
        throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateEmpty'))
      }
      if (Buffer.byteLength(response.bodyText, 'utf8') > UPDATE_CHECK_MAX_BODY_BYTES) {
        throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateOversize'))
      }
      if (response.status === 404) {
        throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateNotPublished'))
      }
      if (response.status === 403 || response.status === 429) {
        throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateRateLimit'))
      }
      if (response.status < 200 || response.status >= 300) {
        throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateHttp', { status: response.status }))
      }

      let payload: unknown
      try {
        payload = JSON.parse(response.bodyText)
      } catch {
        throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateInvalidJson'))
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateInvalidFormat'))
      }
      const release = payload as Record<string, unknown>
      if (release.draft === true) {
        throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateDraft'))
      }
      const latest = typeof release.tag_name === 'string' ? parseSemver(release.tag_name) : null
      if (!latest || release.prerelease === true || latest.prerelease.length ||
          !/^v?\d+\.\d+\.\d+$/.test(String(release.tag_name))) {
        throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateInvalidTag'))
      }
      const latestVersion = cleanVersionString(String(release.tag_name))
      const current = parseSemver(currentVersion)

      if (!current) throw new UpdateCheckError(tShared(getAppLocale(), 'services:updateCurrentVersion'))
      const updateAvailable = compareSemver(latest, current) > 0
      const parsedAssets = parseReleaseAssets(
        release.assets,
        latestVersion,
        options.labBuild,
        options.platform ?? process.platform,
        options.arch ?? process.arch
      )
      return {
        ...base,
        latestVersion,
        updateAvailable,
        releaseName: cleanText(release.name, 200),
        releaseUrl: sanitizeReleaseUrl(release.html_url),
        publishedAt: sanitizePublishedAt(release.published_at),
        releaseNotesSummary: summarizeReleaseNotes(release.body),
        status: updateAvailable ? 'update_available' : 'up_to_date',
        errorMessage: null,
        ...parsedAssets
      }
    } catch (err) {
      const message =
        err instanceof UpdateCheckError
          ? err.message
          : controller.signal.aborted
            ? tShared(getAppLocale(), 'services:updateTimeout')
            : tShared(getAppLocale(), 'services:updateOffline')
      return { ...base, status: 'offline_or_error', errorMessage: message }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async checkForUpdate(input?: CheckGithubUpdateInput): Promise<GithubUpdateCheckResult> {
      const force = input?.force === true
      const nowMs = nowProvider().getTime()
      if (!force && cache && nowMs - cache.atMs >= 0 && nowMs - cache.atMs < UPDATE_CHECK_CACHE_TTL_MS) {
        return { ...cache.result }
      }
      if (inFlight) return inFlight
      inFlight = execute()
        .then((result) => {
          if (result.status !== 'offline_or_error') {
            cache = { atMs: nowProvider().getTime(), result }
          }
          return { ...result }
        })
        .finally(() => {
          inFlight = null
        })
      return inFlight
    }
  }
}
