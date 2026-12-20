import crypto from 'node:crypto'
import { spawn as nodeSpawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { APP_VERSION, PROJECT_USER_AGENT } from '../appVersion'
import type {
  AppUpdateDownloadState,
  AppUpdateInstallResult,
  AppUpdateSettings,
  AppUpdateStateSnapshot,
  GithubUpdateCheckResult
} from '../../shared/types/domain'
import type {
  CheckGithubUpdateInput,
  DownloadAppUpdateInput,
  InstallAppUpdateInput,
  UpdateAppUpdateSettingsInput
} from '../../shared/types/ipc'
import {
  UPDATE_CHECK_SESSION_PARTITION,
  cleanVersionString,
  releaseFileUrl,
  parseSemver,
  compareSemver,
  sanitizeReleaseAssetUrl,
  type UpdateCheckSessionLike
} from './updateCheckService'

// ---------------------------------------------------------------------------
// Constants & Strict Allowlists
// ---------------------------------------------------------------------------

export const APP_UPDATE_SETTINGS_FILE_NAME = 'update-settings.json' as const

export const DEFAULT_APP_UPDATE_SETTINGS: Readonly<AppUpdateSettings> = {
  autoCheckOnStartup: false,
  autoDownloadUpdates: false
}

export const APP_UPDATE_ALLOWED_DOWNLOAD_HOSTS: ReadonlySet<string> = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
])

export const APP_UPDATE_MAX_REDIRECTS = 4
export const APP_UPDATE_EXE_MAX_BYTES = 250 * 1024 * 1024 // 250 MiB
export const APP_UPDATE_SUMS_MAX_BYTES = 64 * 1024 // 64 KiB
export const APP_UPDATE_SUMS_TIMEOUT_MS = 15_000
export const APP_UPDATE_EXE_TIMEOUT_MS = 10 * 60 * 1000 // 10 min

const EXPLICIT_PORT_RE = /^https:\/\/[^/?#]*:\d+(?:[/?#]|$)/i
// eslint-disable-next-line no-control-regex
const URL_FORBIDDEN_CHARS_RE = /[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\\]/
const SAFE_INSTALLER_ASSET_RE = /^Gildstep(?:Lab)?-Setup-[A-Za-z0-9._-]+\.exe$/i
const SAFE_PORTABLE_ASSET_RE = /^Gildstep(?:Lab)?-[A-Za-z0-9._-]+-portable\.exe$/i
const SAFE_MAC_DMG_ASSET_RE = /^Gildstep(?:Lab)?-[A-Za-z0-9._-]+-mac-(?:arm64|x64)\.dmg$/i
const SHA256_LINE_RE = /^([0-9a-fA-F]{64})[ \t]+\*?(.+?)$/
const SHA256_HEX_RE = /^[0-9a-f]{64}$/

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

export type AppUpdateFetchAsset = (
  url: string,
  opts: {
    maxBytes: number
    onProgress?: (downloaded: number, total: number | null) => void
    signal?: AbortSignal
  }
) => Promise<Buffer>

export interface AppUpdaterServiceDeps {
  labBuild?: boolean
  securityDir: string
  updatesDir: string
  isPortableRuntime: () => boolean
  checkForUpdate: (input?: CheckGithubUpdateInput) => Promise<GithubUpdateCheckResult>
  fetchAsset?: AppUpdateFetchAsset
  getSession?: () => UpdateCheckSessionLike | Promise<UpdateCheckSessionLike>
  createPreUpgradeBackup?: () => Promise<string | null>
  spawnInstaller?: (exePath: string, args: string[]) => void | Promise<void>
  openFolder?: (dirPath: string) => Promise<string>
  requestQuit?: () => void
  platform?: NodeJS.Platform
  arch?: string
  now?: () => Date
}

export interface AppUpdaterService {
  getState(): AppUpdateStateSnapshot
  getSettings(): AppUpdateSettings
  setSettings(input: UpdateAppUpdateSettingsInput): AppUpdateStateSnapshot
  updateSettings(input: UpdateAppUpdateSettingsInput): AppUpdateStateSnapshot
  checkForUpdate(input?: CheckGithubUpdateInput): Promise<GithubUpdateCheckResult>
  downloadUpdate(input?: DownloadAppUpdateInput): Promise<AppUpdateStateSnapshot>
  installUpdate(input?: InstallAppUpdateInput): Promise<AppUpdateInstallResult>
  cancelDownload(): void
}

// ---------------------------------------------------------------------------
// Pure Security & Checksum Helpers
// ---------------------------------------------------------------------------

/**
 * Validates any URL (initial or redirect hop) used for update asset download:
 * HTTPS only, host in strict GitHub asset allowlist, zero credentials, zero explicit/custom ports.
 */
export function isAllowedAppUpdateDownloadUrl(raw: string): boolean {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 4096) return false
  if (URL_FORBIDDEN_CHARS_RE.test(trimmed)) return false
  if (EXPLICIT_PORT_RE.test(trimmed)) return false
  try {
    const u = new URL(trimmed)
    return (
      u.protocol === 'https:' &&
      APP_UPDATE_ALLOWED_DOWNLOAD_HOSTS.has(u.hostname.toLowerCase()) &&
      !u.username &&
      !u.password &&
      u.port === ''
    )
  } catch {
    return false
  }
}

/**
 * Parses `SHA256SUMS.txt` (`<64-hex>  <assetName>`) and returns the lowercase
 * 64-character SHA-256 hex digest for the exact `assetName`.
 * Rejects duplicate conflicting entries for the same asset name.
 */
export function parseSha256SumsForAsset(sumsText: string, assetName: string): string | null {
  if (typeof sumsText !== 'string' || typeof assetName !== 'string') return null
  const targetName = assetName.trim()
  if (!targetName || targetName.includes('/') || targetName.includes('\\') || targetName.includes('..')) {
    return null
  }

  let matchedHash: string | null = null
  for (const rawLine of sumsText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const m = SHA256_LINE_RE.exec(line)
    if (!m) continue
    const digest = m[1].toLowerCase()
    const fileField = m[2].trim()
    if (fileField !== targetName) continue
    if (matchedHash !== null && matchedHash !== digest) {
      // Conflicting duplicate entries for the same asset -> fail closed
      return null
    }
    matchedHash = digest
  }
  return matchedHash
}

function hashesMatchTimingSafe(actualHex: string, expectedHex: string): boolean {
  const a = actualHex.toLowerCase()
  const b = expectedHex.toLowerCase()
  if (!SHA256_HEX_RE.test(a) || !SHA256_HEX_RE.test(b)) return false
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
}

/**
 * Computes SHA-256 of a regular local file through a single opened file descriptor,
 * rejecting symlinks, hard links, TOCTOU swaps, empty files, and oversized files.
 */
export function computeFileSha256Bounded(filePath: string, maxBytes: number): string {
  const lstat = fs.lstatSync(filePath, { bigint: true })
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw new Error('Update binary must be a regular file (symlinks rejected).')
  }
  if (lstat.nlink > 1n) {
    throw new Error('Update binary cannot be a hard link.')
  }
  if (lstat.size <= 0n || lstat.size > BigInt(maxBytes)) {
    throw new Error('Update binary size is empty or exceeds the 250 MiB safety limit.')
  }

  let fd: number | null = null
  try {
    fd = fs.openSync(filePath, 'r')
    const fstat = fs.fstatSync(fd, { bigint: true })
    if (!fstat.isFile() || fstat.dev !== lstat.dev || fstat.ino !== lstat.ino || fstat.nlink > 1n) {
      throw new Error('Update binary changed or failed integrity handle verification while reading.')
    }
    if (fstat.size <= 0n || fstat.size > BigInt(maxBytes)) {
      throw new Error('Update binary size is empty or exceeds the 250 MiB safety limit.')
    }

    const hash = crypto.createHash('sha256')
    const chunk = Buffer.allocUnsafe(256 * 1024)
    let totalRead = 0
    for (;;) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, totalRead)
      if (n <= 0) break
      totalRead += n
      if (totalRead > maxBytes) {
        throw new Error('Update binary exceeded maximum allowed byte cap while hashing.')
      }
      hash.update(chunk.subarray(0, n))
    }
    if (totalRead <= 0) {
      throw new Error('Update binary is empty.')
    }
    return hash.digest('hex').toLowerCase()
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
    }
  }
}

function isSafeTargetAssetName(
  assetName: string | null | undefined,
  isPortable: boolean,
  platform: NodeJS.Platform = process.platform
): assetName is string {
  if (typeof assetName !== 'string') return false
  const trimmed = assetName.trim()
  if (!trimmed || trimmed !== assetName || path.basename(trimmed) !== trimmed || trimmed.includes('..')) {
    return false
  }
  if (platform === 'darwin') {
    return SAFE_MAC_DMG_ASSET_RE.test(trimmed)
  }
  return isPortable ? SAFE_PORTABLE_ASSET_RE.test(trimmed) : SAFE_INSTALLER_ASSET_RE.test(trimmed)
}

function sanitizeSettings(raw: unknown): AppUpdateSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_APP_UPDATE_SETTINGS }
  }
  const obj = raw as Record<string, unknown>
  return {
    autoCheckOnStartup:
      typeof obj.autoCheckOnStartup === 'boolean'
        ? obj.autoCheckOnStartup
        : DEFAULT_APP_UPDATE_SETTINGS.autoCheckOnStartup,
    autoDownloadUpdates:
      typeof obj.autoDownloadUpdates === 'boolean'
        ? obj.autoDownloadUpdates
        : DEFAULT_APP_UPDATE_SETTINGS.autoDownloadUpdates
  }
}

// ---------------------------------------------------------------------------
// Default Session Transport (strict allowlist + bounded streaming)
// ---------------------------------------------------------------------------

async function readBinaryBounded(
  res: Response,
  maxBytes: number,
  onProgress?: (downloaded: number, total: number | null) => void
): Promise<Buffer> {
  const declaredRaw = Number.parseInt(res.headers.get('content-length') ?? '', 10)
  const declaredTotal = Number.isFinite(declaredRaw) && declaredRaw > 0 ? declaredRaw : null
  if (declaredTotal !== null && declaredTotal > maxBytes) {
    throw new Error(`Asset size (${declaredTotal} bytes) exceeds safety limit (${maxBytes} bytes).`)
  }

  if (!res.body) {
    const ab = await res.arrayBuffer()
    if (ab.byteLength > maxBytes) {
      throw new Error(`Asset exceeded safety limit (${maxBytes} bytes).`)
    }
    onProgress?.(ab.byteLength, declaredTotal ?? ab.byteLength)
    return Buffer.from(ab)
  }

  const reader = res.body.getReader()
  const chunks: Buffer[] = []
  let downloaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value && value.byteLength > 0) {
      downloaded += value.byteLength
      if (downloaded > maxBytes) {
        try {
          await reader.cancel()
        } catch {
          // ignore
        }
        throw new Error(`Asset download exceeded safety limit (${maxBytes} bytes).`)
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
      onProgress?.(downloaded, declaredTotal)
    }
  }
  return Buffer.concat(chunks, downloaded)
}

export function createElectronSessionFetchAsset(
  getSession: () => UpdateCheckSessionLike | Promise<UpdateCheckSessionLike>
): AppUpdateFetchAsset {
  return async (url, opts) => {
    const ses = await getSession()
    let currentUrl = url
    for (let hop = 0; hop <= APP_UPDATE_MAX_REDIRECTS; hop += 1) {
      if (!isAllowedAppUpdateDownloadUrl(currentUrl)) {
        throw new Error('Blocked update asset download from an unapproved host.')
      }
      if (hop === 0 && !sanitizeReleaseAssetUrl(currentUrl)) {
        throw new Error('Initial release asset URL must point to github.com/suirinx/gildstep/releases/download/.')
      }
      const res = await ses.fetch(currentUrl, {
        method: 'GET',
        headers: {
          'User-Agent': PROJECT_USER_AGENT,
          Accept: 'application/octet-stream, text/plain;q=0.9'
        },
        redirect: 'manual',
        credentials: 'omit',
        signal: opts.signal
      } as RequestInit)

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location')
        if (!location) {
          throw new Error(`Update download redirect (HTTP ${res.status}) missing Location header.`)
        }
        currentUrl = new URL(location, currentUrl).toString()
        continue
      }

      const finalUrl = res.url && res.url.length > 0 ? res.url : currentUrl
      if (!isAllowedAppUpdateDownloadUrl(finalUrl)) {
        throw new Error('Discarded update download response from an unapproved host.')
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`Update download failed with HTTP ${res.status}.`)
      }
      return readBinaryBounded(res, opts.maxBytes, opts.onProgress)
    }
    throw new Error(`Update download exceeded maximum redirect limit (${APP_UPDATE_MAX_REDIRECTS}).`)
  }
}

async function defaultSpawnInstaller(exePath: string, args: string[]): Promise<void> {
  const child = nodeSpawn(exePath, args, {
    detached: true,
    stdio: 'ignore',
    shell: false,
    windowsHide: args.includes('/S')
  })
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', resolve)
  })
  child.unref()
}

async function defaultOpenFolder(dirPath: string): Promise<string> {
  const { shell } = await import('electron')
  return shell.openPath(dirPath)
}

function removeFileQuietly(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: true })
    }
  } catch {
    // best effort cleanup
  }
}

// ---------------------------------------------------------------------------
// Service Implementation
// ---------------------------------------------------------------------------

export function createAppUpdaterService(deps: AppUpdaterServiceDeps): AppUpdaterService {
  const now = deps.now ?? (() => new Date())
  const platform = deps.platform ?? process.platform
  const arch = deps.arch ?? process.arch
  const isMac = platform === 'darwin'
  const macArch = arch === 'arm64' ? 'arm64' : 'x64'
  const settingsPath = path.join(deps.securityDir, APP_UPDATE_SETTINGS_FILE_NAME)
  const resolvedUpdatesDir = path.resolve(deps.updatesDir)
  const fetchAsset: AppUpdateFetchAsset =
    deps.fetchAsset ??
    createElectronSessionFetchAsset(
      deps.getSession ??
        (async () => {
          const { session } = await import('electron')
          return session.fromPartition(UPDATE_CHECK_SESSION_PARTITION)
        })
    )
  const spawnInstaller = deps.spawnInstaller ?? defaultSpawnInstaller
  const openFolder = deps.openFolder ?? defaultOpenFolder

  let cachedSettings: AppUpdateSettings | null = null
  let corruptSettingsPending = false
  let lastCheck: GithubUpdateCheckResult | null = null
  let verifiedExpectedSha256: string | null = null
  let activeDownloadPromise: Promise<AppUpdateStateSnapshot> | null = null
  let activeDownloadController: AbortController | null = null
  let installing = false

  let downloadState: AppUpdateDownloadState = {
    status: 'idle',
    targetVersion: null,
    assetName: null,
    isPortableRuntime: Boolean(deps.isPortableRuntime()),
    downloadedBytes: 0,
    totalBytes: null,
    progressPct: null,
    sha256Verified: false,
    downloadedPath: null,
    backupPathBeforeUpgrade: null,
    errorMessage: null,
    updatedAt: now().toISOString()
  }

  const touchDownloadState = (patch: Partial<AppUpdateDownloadState>): void => {
    downloadState = {
      ...downloadState,
      ...patch,
      isPortableRuntime: Boolean(deps.isPortableRuntime()),
      updatedAt: now().toISOString()
    }
  }

  const loadSettings = (): AppUpdateSettings => {
    if (cachedSettings) return { ...cachedSettings }
    let loaded: AppUpdateSettings = { ...DEFAULT_APP_UPDATE_SETTINGS }
    try {
      if (fs.existsSync(settingsPath)) {
        const text = fs.readFileSync(settingsPath, 'utf8')
        try {
          loaded = sanitizeSettings(JSON.parse(text))
        } catch {
          corruptSettingsPending = true
          loaded = { ...DEFAULT_APP_UPDATE_SETTINGS }
        }
      }
    } catch {
      loaded = { ...DEFAULT_APP_UPDATE_SETTINGS }
    }
    cachedSettings = loaded
    return { ...loaded }
  }

  const persistSettings = (next: AppUpdateSettings): void => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    if (corruptSettingsPending && fs.existsSync(settingsPath)) {
      const stamp = now().toISOString().replace(/[:.]/g, '-')
      try {
        fs.copyFileSync(settingsPath, `${settingsPath}.corrupt-${stamp}.bak`)
      } catch {
        // best effort
      }
    }
    const tmp = `${settingsPath}.${process.pid}.${Date.now()}.tmp`
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      fs.renameSync(tmp, settingsPath)
      corruptSettingsPending = false
    } finally {
      removeFileQuietly(tmp)
    }
  }

  const snapshot = (): AppUpdateStateSnapshot => ({
    labBuild: Boolean(deps.labBuild),
    settings: loadSettings(),
    download: {
      ...downloadState,
      isPortableRuntime: Boolean(deps.isPortableRuntime())
    },
    lastCheck: lastCheck ? { ...lastCheck } : null
  })

  const setSettings = (input: UpdateAppUpdateSettingsInput): AppUpdateStateSnapshot => {
    const current = loadSettings()
    const next: AppUpdateSettings = {
      autoCheckOnStartup:
        typeof input?.autoCheckOnStartup === 'boolean'
          ? input.autoCheckOnStartup
          : current.autoCheckOnStartup,
      autoDownloadUpdates:
        typeof input?.autoDownloadUpdates === 'boolean'
          ? input.autoDownloadUpdates
          : current.autoDownloadUpdates
    }
    persistSettings(next)
    cachedSettings = next
    return snapshot()
  }

  const checkForUpdate = async (input?: CheckGithubUpdateInput): Promise<GithubUpdateCheckResult> => {
    const isPortable = Boolean(deps.isPortableRuntime())
    if (lastCheck && (activeDownloadPromise || installing)) return { ...lastCheck }
    if (downloadState.status !== 'downloading' && downloadState.status !== 'installing' && downloadState.status !== 'ready_to_install') {
      touchDownloadState({ status: 'checking', errorMessage: null })
    }
    const rawResult = await deps.checkForUpdate(input)
    const result: GithubUpdateCheckResult = {
      ...rawResult,
      currentVersion: cleanVersionString(rawResult.currentVersion || '') || APP_VERSION
    }
    if (activeDownloadPromise || installing) return { ...(lastCheck ?? result) }
    result.packageUnavailable = result.updateAvailable && (!result.sha256SumsUrl ||
      !(isPortable ? result.portableAssetUrl : result.installerAssetUrl))
    if (result.status === 'offline_or_error' && downloadState.status === 'ready_to_install') {
      return { ...result }
    }
    lastCheck = { ...result }
    if (!result.updateAvailable || result.latestVersion !== downloadState.targetVersion || result.packageUnavailable) {
      verifiedExpectedSha256 = null
      touchDownloadState({ downloadedPath: null, sha256Verified: false, progressPct: null, assetName: null,
        targetVersion: result.latestVersion, downloadedBytes: 0, totalBytes: null })
    }

    if (downloadState.status !== 'downloading' && downloadState.status !== 'installing') {
      if (result.status === 'offline_or_error') {
        touchDownloadState({
          status: 'error',
          errorMessage: result.errorMessage ?? 'Failed to check GitHub release.'
        })
      } else if (result.updateAvailable) {
        const alreadyReadyForSameVersion =
          downloadState.status === 'ready_to_install' &&
          downloadState.sha256Verified &&
          downloadState.targetVersion === result.latestVersion &&
          Boolean(downloadState.downloadedPath)
        if (!alreadyReadyForSameVersion) {
          const assetName = isPortable
            ? (result.portableAssetName ?? null)
            : (result.installerAssetName ?? null)
          touchDownloadState({
            status: 'available',
            targetVersion: result.latestVersion,
            assetName,
            errorMessage: null
          })
        }
      } else {
        touchDownloadState({
          status: 'up_to_date',
          targetVersion: result.latestVersion,
          assetName: null,
          errorMessage: null
        })
      }
    }
    return { ...result }
  }

  const executeDownload = async (input?: DownloadAppUpdateInput): Promise<AppUpdateStateSnapshot> => {
    const isPortable = Boolean(deps.isPortableRuntime())
    const controller = new AbortController()
    activeDownloadController = controller
    let partPath: string | null = null

    try {
      let check = lastCheck
      if (!check || input?.force === true || check.status === 'offline_or_error') {
        touchDownloadState({ status: 'checking', errorMessage: null })
        check = await deps.checkForUpdate({ force: input?.force === true })
        lastCheck = { ...check }
      }

      if (check.status === 'offline_or_error') {
        verifiedExpectedSha256 = null
        touchDownloadState({
          status: 'error',
          sha256Verified: false,
          downloadedPath: null,
          errorMessage: check.errorMessage ?? 'Unable to reach GitHub releases.'
        })
        return snapshot()
      }

      const current = parseSemver(check.currentVersion)
      const next = parseSemver(check.latestVersion ?? '')
      if (!check.updateAvailable || !current || !next || next.prerelease.length || compareSemver(next, current) <= 0) {
        verifiedExpectedSha256 = null
        touchDownloadState({
          status: 'up_to_date',
          sha256Verified: false,
          downloadedPath: null,
          targetVersion: check.latestVersion,
          errorMessage: null
        })
        return snapshot()
      }

      if (
        input?.targetVersion &&
        check.latestVersion &&
        cleanVersionString(input.targetVersion) !== cleanVersionString(check.latestVersion)
      ) {
        verifiedExpectedSha256 = null
        touchDownloadState({
          status: 'error',
          sha256Verified: false,
          downloadedPath: null,
          errorMessage: `Requested version (${input.targetVersion}) does not match latest GitHub release (${check.latestVersion}).`
        })
        return snapshot()
      }

      const assetName = isPortable ? (check.portableAssetName ?? null) : (check.installerAssetName ?? null)
      const assetUrl = isPortable ? (check.portableAssetUrl ?? null) : (check.installerAssetUrl ?? null)
      const sha256SumsUrl = check.sha256SumsUrl ?? null

      const prefix = deps.labBuild ? 'GildstepLab' : 'Gildstep'
      const version = check.latestVersion ?? ''
      const expectedName = isMac
        ? `${prefix}-${version}-mac-${macArch}.dmg`
        : isPortable
          ? `${prefix}-${version}-portable.exe`
          : `${prefix}-Setup-${version}.exe`
      if (!isSafeTargetAssetName(assetName, isPortable, platform) || assetName !== expectedName) {
        verifiedExpectedSha256 = null
        touchDownloadState({
          status: 'error',
          targetVersion: check.latestVersion,
          assetName: null,
          sha256Verified: false,
          downloadedPath: null,
          errorMessage: isMac
            ? `Latest release does not publish a valid macOS (${macArch}) DMG asset.`
            : isPortable
              ? 'Latest release does not publish a valid portable Windows executable asset.'
              : 'Latest release does not publish a valid Windows NSIS installer asset.'
        })
        return snapshot()
      }

      const validatedAssetUrl = sanitizeReleaseAssetUrl(assetUrl)
      if (!validatedAssetUrl || validatedAssetUrl !== releaseFileUrl(version, assetName)) {
        verifiedExpectedSha256 = null
        touchDownloadState({
          status: 'error',
          targetVersion: check.latestVersion,
          assetName,
          sha256Verified: false,
          downloadedPath: null,
          errorMessage: 'Release asset download URL failed strict GitHub host/path validation.'
        })
        return snapshot()
      }

      const validatedSumsUrl = sanitizeReleaseAssetUrl(sha256SumsUrl)
      if (!validatedSumsUrl || validatedSumsUrl !== releaseFileUrl(version, 'SHA256SUMS.txt')) {
        verifiedExpectedSha256 = null
        touchDownloadState({
          status: 'error',
          targetVersion: check.latestVersion,
          assetName,
          sha256Verified: false,
          downloadedPath: null,
          errorMessage: 'Release is missing a valid SHA256SUMS.txt asset; refusing unverified download.'
        })
        return snapshot()
      }

      verifiedExpectedSha256 = null
      touchDownloadState({
        status: 'downloading',
        targetVersion: check.latestVersion,
        assetName,
        downloadedBytes: 0,
        totalBytes: null,
        progressPct: 0,
        sha256Verified: false,
        downloadedPath: null,
        errorMessage: null
      })

      // 1. Download & parse SHA256SUMS.txt (strict 64 KiB cap)
      const sumsTimer = setTimeout(() => controller.abort(new Error('SHA256SUMS timeout')), APP_UPDATE_SUMS_TIMEOUT_MS)
      let sumsBuf: Buffer
      try {
        sumsBuf = await fetchAsset(validatedSumsUrl, {
          maxBytes: APP_UPDATE_SUMS_MAX_BYTES,
          signal: controller.signal
        })
      } finally {
        clearTimeout(sumsTimer)
      }
      if (!Buffer.isBuffer(sumsBuf) || sumsBuf.byteLength === 0 || sumsBuf.byteLength > APP_UPDATE_SUMS_MAX_BYTES) {
        throw new Error('SHA256SUMS.txt is empty or exceeds the 64 KiB safety cap.')
      }

      const expectedSha256 = parseSha256SumsForAsset(sumsBuf.toString('utf8'), assetName)
      if (!expectedSha256) {
        throw new Error(`SHA256SUMS.txt does not contain a unique valid SHA-256 entry for ${assetName}.`)
      }

      // 2. Download EXE atomically to `<updatesDir>/<assetName>.part` (strict 250 MiB cap)
      fs.mkdirSync(resolvedUpdatesDir, { recursive: true })
      const finalPath = path.resolve(resolvedUpdatesDir, assetName)
      partPath = path.resolve(resolvedUpdatesDir, `${assetName}.part`)
      if (path.dirname(finalPath) !== resolvedUpdatesDir || path.dirname(partPath) !== resolvedUpdatesDir) {
        throw new Error('Resolved update target path escapes updatesDir.')
      }
      removeFileQuietly(partPath)

      const exeTimer = setTimeout(() => controller.abort(new Error('Download timeout')), APP_UPDATE_EXE_TIMEOUT_MS)
      let exeBuf: Buffer
      try {
        exeBuf = await fetchAsset(validatedAssetUrl, {
          maxBytes: APP_UPDATE_EXE_MAX_BYTES,
          signal: controller.signal,
          onProgress: (downloaded, total) => {
            const safeDownloaded = Math.max(0, Math.trunc(downloaded))
            const safeTotal = total !== null && Number.isFinite(total) && total > 0 ? Math.trunc(total) : null
            const pct =
              safeTotal !== null ? Math.min(100, Math.max(0, Math.round((safeDownloaded / safeTotal) * 100))) : null
            touchDownloadState({
              downloadedBytes: safeDownloaded,
              totalBytes: safeTotal,
              progressPct: pct
            })
          }
        })
      } finally {
        clearTimeout(exeTimer)
      }

      if (!Buffer.isBuffer(exeBuf) || exeBuf.byteLength === 0 || exeBuf.byteLength > APP_UPDATE_EXE_MAX_BYTES) {
        throw new Error('Downloaded update binary is empty or exceeds the 250 MiB safety cap.')
      }

      fs.writeFileSync(partPath, exeBuf, { mode: 0o600 })

      // 3. Compute real SHA-256 on disk and verify exact case-insensitive match
      const actualSha256 = computeFileSha256Bounded(partPath, APP_UPDATE_EXE_MAX_BYTES)
      if (!hashesMatchTimingSafe(actualSha256, expectedSha256)) {
        // NEVER leave an unverified or tampered binary on disk!
        removeFileQuietly(partPath)
        partPath = null
        verifiedExpectedSha256 = null
        touchDownloadState({
          status: 'error',
          sha256Verified: false,
          downloadedPath: null,
          progressPct: null,
          errorMessage: `SHA-256 verification failed for ${assetName}; unverified download deleted.`
        })
        return snapshot()
      }

      // 4. Atomic rename `.part` -> final verified executable path
      fs.renameSync(partPath, finalPath)
      partPath = null
      verifiedExpectedSha256 = expectedSha256

      touchDownloadState({
        status: 'ready_to_install',
        targetVersion: check.latestVersion,
        assetName,
        downloadedBytes: exeBuf.byteLength,
        totalBytes: exeBuf.byteLength,
        progressPct: 100,
        sha256Verified: true,
        downloadedPath: finalPath,
        errorMessage: null
      })
      return snapshot()
    } catch (err) {
      if (partPath) {
        removeFileQuietly(partPath)
        partPath = null
      }
      verifiedExpectedSha256 = null
      const message = err instanceof Error ? err.message : String(err)
      touchDownloadState({
        status: 'error',
        sha256Verified: false,
        downloadedPath: null,
        progressPct: null,
        errorMessage: message || 'Update download failed.'
      })
      return snapshot()
    } finally {
      if (activeDownloadController === controller) {
        activeDownloadController = null
      }
    }
  }

  const downloadUpdate = (input?: DownloadAppUpdateInput): Promise<AppUpdateStateSnapshot> => {
    if (installing || downloadState.status === 'installing') return Promise.resolve(snapshot())
    if (activeDownloadPromise) return activeDownloadPromise
    activeDownloadPromise = executeDownload(input).finally(() => {
      activeDownloadPromise = null
    })
    return activeDownloadPromise
  }

  const cancelDownload = (): void => {
    activeDownloadController?.abort(new Error('Update download cancelled.'))
  }

  const installUpdate = async (input?: InstallAppUpdateInput): Promise<AppUpdateInstallResult> => {
    const isPortable = Boolean(deps.isPortableRuntime())
    if (installing || activeDownloadPromise || downloadState.status === 'installing') {
      return {
        launched: false,
        isPortable,
        backupPath: downloadState.backupPathBeforeUpgrade,
        targetPath: downloadState.downloadedPath,
        message: 'An update installation is already in progress.'
      }
    }

    if (
      downloadState.status !== 'ready_to_install' ||
      !downloadState.sha256Verified ||
      !downloadState.downloadedPath ||
      !verifiedExpectedSha256
    ) {
      return {
        launched: false,
        isPortable,
        backupPath: null,
        targetPath: null,
        message: 'No SHA-256 verified update package is ready to install.'
      }
    }

    const targetPath = path.resolve(downloadState.downloadedPath)
    if (path.dirname(targetPath) !== resolvedUpdatesDir || !fs.existsSync(targetPath)) {
      verifiedExpectedSha256 = null
      touchDownloadState({
        status: 'error',
        sha256Verified: false,
        downloadedPath: null,
        errorMessage: 'Verified update package is missing from disk; please download again.'
      })
      return {
        launched: false,
        isPortable,
        backupPath: null,
        targetPath: null,
        message: 'Verified update package is missing from disk; please download again.'
      }
    }

    // Re-verify SHA-256 on disk immediately before backup / launch!
    try {
      const diskSha256 = computeFileSha256Bounded(targetPath, APP_UPDATE_EXE_MAX_BYTES)
      if (!hashesMatchTimingSafe(diskSha256, verifiedExpectedSha256)) {
        removeFileQuietly(targetPath)
        verifiedExpectedSha256 = null
        touchDownloadState({
          status: 'error',
          sha256Verified: false,
          downloadedPath: null,
          errorMessage: 'Update binary failed pre-install SHA-256 re-verification and was removed.'
        })
        return {
          launched: false,
          isPortable,
          backupPath: null,
          targetPath: null,
          message: 'Update binary failed pre-install SHA-256 re-verification and was removed.'
        }
      }
    } catch (err) {
      verifiedExpectedSha256 = null
      const msg = err instanceof Error ? err.message : String(err)
      touchDownloadState({
        status: 'error',
        sha256Verified: false,
        downloadedPath: null,
        errorMessage: `Pre-install update verification failed: ${msg}`
      })
      return {
        launched: false,
        isPortable,
        backupPath: null,
        targetPath: null,
        message: `Pre-install update verification failed: ${msg}`
      }
    }

    installing = true
    try {
      touchDownloadState({ status: 'installing', errorMessage: null })

      // Always create pre-upgrade hot backup of personal ledger FIRST (unless explicitly disabled)
      let backupPath: string | null = null
      if (input?.createBackupBeforeUpgrade !== false && deps.createPreUpgradeBackup) {
        try {
          backupPath = await deps.createPreUpgradeBackup()
          if (!backupPath?.trim()) throw new Error('Backup unavailable')
          touchDownloadState({ backupPathBeforeUpgrade: backupPath })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          touchDownloadState({
            status: 'error',
            errorMessage: `Pre-upgrade ledger backup failed; installation aborted: ${msg}`
          })
          return {
            launched: false,
            isPortable,
            backupPath: null,
            targetPath,
            message: `Pre-upgrade ledger backup failed; installation aborted: ${msg}`
          }
        }
      }

      // The backup runs asynchronously. Recheck the bytes after this pause for both editions.
      try {
        if (!hashesMatchTimingSafe(computeFileSha256Bounded(targetPath, APP_UPDATE_EXE_MAX_BYTES), verifiedExpectedSha256)) {
          throw new Error('The downloaded file changed.')
        }
      } catch {
        verifiedExpectedSha256 = null
        const message = 'Please download the update again.'
        touchDownloadState({ status: 'error', sha256Verified: false, downloadedPath: null, errorMessage: message })
        return { launched: false, isPortable, backupPath, targetPath: null, message }
      }

      if (isPortable || isMac) {
        try {
          const openTarget = isMac ? targetPath : path.dirname(targetPath)
          const openError = await openFolder(openTarget)
          if (openError) throw new Error('Please try again.')
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          touchDownloadState({
            status: 'ready_to_install',
            backupPathBeforeUpgrade: backupPath,
            errorMessage: isMac
              ? `Failed to open verified macOS DMG: ${msg}`
              : `Failed to open update folder: ${msg}`
          })
          return {
            launched: false,
            isPortable: !isMac,
            backupPath,
            targetPath,
            message: isMac
              ? `Verified macOS DMG is ready, but opening it failed: ${msg}`
              : `Verified portable binary is ready, but opening folder failed: ${msg}`
          }
        }
        touchDownloadState({
          status: 'ready_to_install',
          backupPathBeforeUpgrade: backupPath,
          errorMessage: null
        })
        return {
          launched: isMac,
          folderOpened: true,
          isPortable: !isMac,
          backupPath,
          targetPath,
          message: isMac
            ? 'Verified macOS DMG opened. Drag Gildstep into Applications to complete the update.'
            : 'Portable runtime detected: opened the verified update folder. Close Gildstep and replace your portable EXE safely.'
        }
      }

      const args: string[] = []
      try {
        await spawnInstaller(targetPath, args)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        touchDownloadState({
          status: 'error',
          backupPathBeforeUpgrade: backupPath,
          errorMessage: `Failed to launch verified installer: ${msg}`
        })
        return {
          launched: false,
          isPortable: false,
          backupPath,
          targetPath,
          message: `Failed to launch verified installer: ${msg}`
        }
      }
      deps.requestQuit?.()

      return {
        launched: true,
        isPortable: false,
        backupPath,
        targetPath,
        message: 'The installer is ready. Follow the steps to finish updating.'
      }
    } finally {
      installing = false
    }
  }

  return {
    getState: snapshot,
    getSettings: loadSettings,
    setSettings,
    updateSettings: setSettings,
    checkForUpdate,
    downloadUpdate,
    installUpdate,
    cancelDownload
  }
}
