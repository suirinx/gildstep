import fs from 'node:fs'
import { getAppLocale, tShared, type AppLocale } from '../../shared/i18n/core'
import path from 'node:path'
import * as electron from 'electron'
import {
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  nativeTheme,
  powerMonitor,
  type MenuItemConstructorOptions
} from 'electron'
import type { ProfileId, ThemeMode } from '../../shared/types/domain'
import type { FolioStoragePaths } from '../db/engine'
import type { McpService } from '../services/mcp/mcpService'
import { isTrustedFrameOrigin, type SecurityGuard } from '../security/guard'

export const LIGHT_CANVAS_BG = '#f7f8fa'
export const DARK_CANVAS_BG = '#0b0e14'

export const CHROMIUM_CACHE_DIRS = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'GPUPersistentCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GrShaderCache',
  'ShaderCache'
] as const

const VERSION_MARKER_FILENAME = '.last-boot-version'
const GPU_SAFE_MODE_MARKER_FILENAME = '.gpu-safe-mode'

export type GpuPolicyReason =
  | 'explicit_enable'
  | 'cli_or_env_flag'
  | 'prior_gpu_crash_marker'
  | 'windows_2d_safe_default'
  | 'hardware_default'

export interface GpuPolicyDecision {
  disableHardwareAcceleration: boolean
  reason: GpuPolicyReason
}

export interface ResolveGpuPolicyOptions {
  userDataDir: string
  argv: readonly string[]
  env: Record<string, string | undefined>
  platform?: NodeJS.Platform
}

/**
 * Persists a lightweight marker inside `userDataDir` after a GPU child-process crash so
 * future launches automatically boot in Skia software safe mode.
 * NEVER touches `data/`, `backups/`, `security/`, or `logs/`.
 */
export function recordGpuCrashSafeMode(userDataDir: string, reason = 'crashed'): boolean {
  if (!userDataDir) return false
  try {
    fs.mkdirSync(userDataDir, { recursive: true })
    const safeReason = reason.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 48) || 'crashed'
    const markerPath = path.join(userDataDir, GPU_SAFE_MODE_MARKER_FILENAME)
    fs.writeFileSync(markerPath, `${new Date().toISOString()} ${safeReason}\n`, 'utf-8')
    return true
  } catch {
    return false
  }
}

export function clearGpuCrashSafeMode(userDataDir: string): boolean {
  if (!userDataDir) return false
  const markerPath = path.join(userDataDir, GPU_SAFE_MODE_MARKER_FILENAME)
  try {
    if (fs.existsSync(markerPath)) {
      fs.rmSync(markerPath, { force: true })
      return true
    }
  } catch {
    // Non-fatal
  }
  return false
}

// Treat both flags as a pair so a legacy enable cannot override a new disable (or vice versa).
function hasGildstepGpuPolicy(env: Record<string, string | undefined>): boolean {
  return env.GILDSTEP_ENABLE_GPU !== undefined || env.GILDSTEP_DISABLE_GPU !== undefined
}

/**
 * Determines whether Electron hardware GPU compositing should be disabled before `app.whenReady()`.
 *
 * Gildstep is a pure 2D Swiss financial workbench (HTML/CSS/SVG/2D Canvas, zero WebGL/3D).
 * On Windows hosts with hybrid GPUs or virtual display adapters, Chromium's D3D11/Dawn GPU process
 * can hang or crash (`GPU_crashed`), causing white-screen freezes. Defaulting Windows to Skia
 * software compositing eliminates GPU process crashes completely while preserving crisp HiDPI and
 * 2D Canvas PNG export. Users can still opt in explicitly via `--enable-gpu` or `GILDSTEP_ENABLE_GPU=1`.
 */
export function resolveGpuAccelerationPolicy(
  options: ResolveGpuPolicyOptions
): GpuPolicyDecision {
  const { userDataDir, argv, env } = options
  const platform = options.platform ?? process.platform

  const enable = hasGildstepGpuPolicy(env) ? env.GILDSTEP_ENABLE_GPU : env.FOLIO_ENABLE_GPU
  const explicitEnable =
    enable === '1' || enable === 'true' ||
    argv.some((arg) => arg === '--enable-gpu')
  if (explicitEnable) {
    clearGpuCrashSafeMode(userDataDir)
    return { disableHardwareAcceleration: false, reason: 'explicit_enable' }
  }

  if (shouldDisableHardwareAcceleration(argv, env)) {
    return { disableHardwareAcceleration: true, reason: 'cli_or_env_flag' }
  }

  if (userDataDir && fs.existsSync(path.join(userDataDir, GPU_SAFE_MODE_MARKER_FILENAME))) {
    return { disableHardwareAcceleration: true, reason: 'prior_gpu_crash_marker' }
  }

  if (platform === 'win32') {
    return { disableHardwareAcceleration: true, reason: 'windows_2d_safe_default' }
  }

  return { disableHardwareAcceleration: false, reason: 'hardware_default' }
}

export interface CachePruneResult {
  cleared: string[]
  previousVersion: string | null
  skipped: boolean
}

/**
 * Clears ONLY strictly allowlisted Chromium GPU/Shader/Code/HTTP cache directories when
 * the app version changes (e.g. upgrading v0.1 -> v0.5.1), preventing stale Dawn/GPU/V8
 * caches from stalling frameless Electron startup on a blank frame.
 * NEVER touches `data/`, `backups/`, `security/`, `logs/`, or `Partitions/`.
 */
export function pruneStaleChromiumCachesOnVersionChange(
  userDataDir: string,
  currentVersion: string
): CachePruneResult {
  if (!userDataDir || !fs.existsSync(userDataDir)) {
    return { cleared: [], previousVersion: null, skipped: true }
  }

  const markerPath = path.join(userDataDir, VERSION_MARKER_FILENAME)
  let previousVersion: string | null = null
  try {
    if (fs.existsSync(markerPath)) {
      const raw = fs.readFileSync(markerPath, 'utf-8').trim()
      previousVersion = raw.length > 0 ? raw : null
    }
  } catch {
    previousVersion = null
  }

  if (previousVersion === currentVersion) {
    return { cleared: [], previousVersion, skipped: true }
  }

  const cleared: string[] = []
  for (const dirName of CHROMIUM_CACHE_DIRS) {
    const candidate = path.join(userDataDir, dirName)
    try {
      const stat = fs.lstatSync(candidate)
      if (stat.isDirectory() || stat.isSymbolicLink()) {
        fs.rmSync(candidate, { recursive: true, force: true })
        cleared.push(dirName)
      }
    } catch {
      // Directory missing or locked — ignore non-fatally
    }
  }

  try {
    fs.writeFileSync(markerPath, `${currentVersion}\n`, 'utf-8')
  } catch {
    // Non-fatal if marker cannot be persisted
  }

  return { cleared, previousVersion, skipped: false }
}

/**
 * Checks explicit CLI/env flags allowing software rendering fallback on systems with
 * unstable GPU drivers (`--disable-gpu`, `--safe-mode`, or `GILDSTEP_DISABLE_GPU=1`).
 */
export function shouldDisableHardwareAcceleration(
  argv: readonly string[],
  env: Record<string, string | undefined>
): boolean {
  const disable = hasGildstepGpuPolicy(env) ? env.GILDSTEP_DISABLE_GPU : env.FOLIO_DISABLE_GPU
  if (disable === '1' || disable === 'true') {
    return true
  }
  return argv.some((arg) => arg === '--disable-gpu' || arg === '--safe-mode')
}

/**
 * Maps a renderer console error message into a strictly allowlisted privacy-safe diagnostic code.
 * NEVER echoes raw error text, monetary amounts, symbols, or user filesystem paths.
 */
export function classifySafeConsoleErrorCode(message: string): string {
  const lower = (message ?? '').toLowerCase()
  if (lower.includes('no handler registered')) return 'IPC_NO_HANDLER'
  if (lower.includes('content security policy') || lower.includes('csp')) return 'CSP_VIOLATION'
  if (lower.includes('dynamically imported module') || lower.includes('loading chunk')) {
    return 'CHUNK_LOAD'
  }
  if (/\btypeerror\b/.test(lower)) return 'TYPE_ERROR'
  if (/\breferenceerror\b/.test(lower)) return 'REFERENCE_ERROR'
  if (/\bsyntaxerror\b/.test(lower)) return 'SYNTAX_ERROR'
  if (/\brangeerror\b/.test(lower)) return 'RANGE_ERROR'
  return 'CONSOLE_ERR'
}

export interface LoadMainWindowContentOptions {
  isPackaged: boolean
  devOrigin?: string | null
  rendererHtmlPath: string
}

export function loadMainWindowContent(
  win: BrowserWindow,
  options: LoadMainWindowContentOptions
): Promise<void> {
  if (!options.isPackaged && options.devOrigin) {
    return Promise.resolve(win.loadURL(options.devOrigin)).catch(() => undefined)
  }
  return Promise.resolve(win.loadFile(options.rendererHtmlPath)).catch(() => undefined)
}

function buildRendererLoadFallbackDataUrl(errorCode: number, locale = getAppLocale()): string {
  const safeCode = Number.isFinite(errorCode) ? String(Math.trunc(errorCode)) : 'UNKNOWN'
  const html = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><title>${tShared(locale, 'common:appName')}</title><style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#f7f8fa;color:#0f172a;font-family:"Microsoft YaHei UI",system-ui,sans-serif}main{max-width:440px;background:#fff;border:1px solid #dfe4ec;border-radius:10px;padding:24px;box-shadow:0 10px 28px -6px rgba(15,23,42,.12)}h1{margin:0 0 8px;font-size:16px}p{margin:0 0 12px;font-size:13px;color:#3f4b5e;line-height:1.6}code{background:#ebeff5;padding:2px 6px;border-radius:4px;font-size:12px}</style></head><body><main><h1>${tShared(locale, 'errors:loadTitle')}</h1><p>${tShared(locale, 'errors:loadBody')} <code>--disable-gpu</code></p><p>${tShared(locale, 'errors:code')} <code>LOAD_${safeCode}</code></p></main></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

export const PACKAGED_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"

export interface CspOptions {
  isPackaged: boolean
  devOrigin?: string | null
}

export interface WebRequestSessionLike {
  webRequest: {
    onHeadersReceived: (
      listener: (
        details: { responseHeaders?: Record<string, string[]> },
        callback: (response: { responseHeaders?: Record<string, string[]> }) => void
      ) => void
    ) => void
  }
}

export interface CreateMainWindowOptions {
  preloadPath: string
  rendererHtmlPath: string
  isPackaged: boolean
  devOrigin?: string | null
  packagedRendererRoot?: string | null
  iconPath?: string | null
  theme?: ThemeMode
  guard: SecurityGuard
  isQuitting: () => boolean
  shouldCloseToTray?: () => boolean
  shouldBlurOnUnfocus?: () => boolean
  /** When true, caller invokes `loadMainWindowContent()` explicitly after binding `mainWin` & IPC */
  deferLoad?: boolean
  /** Safety timeout (ms) to force-show window if `ready-to-show` never fires. Default: 3500 */
  readyShowFallbackMs?: number
  /** Automatic retries on real `did-fail-load` before rendering fallback notice. Default: 1 */
  maxLoadRetries?: number
  /** Privacy-safe main.log sink (event + allowlisted code only) */
  onSafeLog?: (event: string, code?: string) => void
}

export interface TrayMenuDependencies {
  guard: SecurityGuard
  onShowWindow: () => void
  onRefreshQuotes: () => void
  onRequestQuit: () => void
  onTogglePrivacy?: () => void
  onQuickRecord?: () => void
  onLockApp?: () => void
}

export interface CreateAppTrayOptions extends TrayMenuDependencies {
  iconPath?: string | null
}

export interface TrayPortfolioSummary {
  totalText: string
  /** Daily official/total change text; empty or unavailable renders honestly as "—" (never fake "0.00"). */
  todayPnlText: string
  /** Round 5: Optional live QDII intraday/overnight estimate text (e.g. "+1.42%"). */
  qdiiEstimateText?: string | null
  /** Round 5: Optional QDII session tag (e.g. "盘中参考" / "Overnight"). */
  qdiiSessionLabel?: string | null
  privacyBlur: boolean
}

export interface AppTrayHandle {
  readonly tray: Tray
  refreshMenu: () => void
  updateSummary: (summary: TrayPortfolioSummary | null) => void
  destroy: () => void
}

export interface PowerMonitorLike {
  on(event: 'lock-screen', listener: () => void): unknown
  on(event: 'suspend', listener: () => void): unknown
  on(event: 'resume', listener: () => void): unknown
  removeListener(event: 'lock-screen', listener: () => void): unknown
  removeListener(event: 'suspend', listener: () => void): unknown
  removeListener(event: 'resume', listener: () => void): unknown
  getSystemIdleTime(): number
}

export interface WirePowerAndIdleLockOptions {
  powerMonitor?: PowerMonitorLike
  mcpService: Pick<McpService, 'invalidateTokensOnContextChange'> | null
  getMcpService?: () => Pick<McpService, 'invalidateTokensOnContextChange'> | null
  onPowerLockOrSuspend?: () => void
  guard: SecurityGuard
  getSettings: () => { lockOnSystemSleep: boolean; autoLockIdleMinutes: number }
  onSystemResume?: () => void
  pollIntervalMs?: number
  setIntervalFn?: typeof setInterval
  clearIntervalFn?: typeof clearInterval
}

function isLocalhostHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1'
}

/**
 * Builds strict renderer Content-Security-Policy header (Spec §5.3).
 * Packaged mode locks `connect-src 'none'` (all network calls happen strictly in Main Process `quotesSession`).
 * Dev mode allows ONLY the verified localhost Vite HMR origin.
 */
export function buildContentSecurityPolicy(options: CspOptions): string {
  if (options.isPackaged || !options.devOrigin) {
    return PACKAGED_CSP
  }

  let devUrl: URL
  try {
    devUrl = new URL(options.devOrigin)
  } catch {
    return PACKAGED_CSP
  }

  if (
    (devUrl.protocol !== 'http:' && devUrl.protocol !== 'https:') ||
    !isLocalhostHostname(devUrl.hostname)
  ) {
    return PACKAGED_CSP
  }

  const origin = devUrl.origin
  const wsOrigin = `${devUrl.protocol === 'https:' ? 'wss:' : 'ws:'}//${devUrl.host}`
  return [
    `default-src 'self' ${origin}`,
    `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${origin}`,
    `style-src 'self' 'unsafe-inline' ${origin}`,
    `img-src 'self' data: ${origin}`,
    `font-src 'self' data: ${origin}`,
    `connect-src 'self' ${origin} ${wsOrigin}`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'"
  ].join('; ')
}

export function attachCspHeaderPolicy(
  targetSession: WebRequestSessionLike,
  options: CspOptions
): void {
  const cspValue = buildContentSecurityPolicy(options)
  targetSession.webRequest.onHeadersReceived((details, callback) => {
    const nextHeaders: Record<string, string[]> = {}
    if (details.responseHeaders) {
      for (const [key, value] of Object.entries(details.responseHeaders)) {
        if (key.toLowerCase() !== 'content-security-policy') {
          nextHeaders[key] = value
        }
      }
    }
    nextHeaders['Content-Security-Policy'] = [cspValue]
    callback({ responseHeaders: nextHeaders })
  })
}

export function resolveWindowBackgroundColor(theme: ThemeMode = 'system'): string {
  if (theme === 'dark') return DARK_CANVAS_BG
  if (theme === 'light') return LIGHT_CANVAS_BG
  return nativeTheme.shouldUseDarkColors ? DARK_CANVAS_BG : LIGHT_CANVAS_BG
}

export function resolveAppIconPath(searchRoots: readonly string[]): string | null {
  const candidates = process.platform === 'win32'
    ? ['resources/icon.ico', 'resources/icon.png', 'icon.ico', 'icon.png']
    : ['resources/icon.png', 'icon.png']

  for (const root of searchRoots) {
    for (const rel of candidates) {
      const fullPath = path.resolve(root, rel)
      if (fs.existsSync(fullPath)) {
        return fullPath
      }
    }
  }
  return null
}

export type ExplorerTargetRole = 'backups' | 'logs' | 'corrupted'

/**
 * Resolves a named Explorer shortcut target to its canonical `%APPDATA%\Gildstep` subdirectory,
 * strictly isolated by active profile (Invariant: `'demo'` shortcuts NEVER resolve into `'real'` dirs!).
 */
export function resolveExplorerTargetPath(
  target: ExplorerTargetRole,
  storagePaths: FolioStoragePaths,
  activeProfile: ProfileId = 'real'
): string {
  switch (target) {
    case 'backups':
      return activeProfile === 'demo' ? storagePaths.demoBackupsDir : storagePaths.backupsDir
    case 'logs':
      return storagePaths.logsDir
    case 'corrupted':
      return activeProfile === 'demo'
        ? path.join(storagePaths.demoBackupsDir, 'corrupted')
        : storagePaths.corruptedBackupsDir
  }
}

export interface AllowedExplorerPathOptions {
  role?: ExplorerTargetRole
  activeProfile?: ProfileId
}

function isPathInsideDirectory(candidatePath: string, parentDir: string): boolean {
  const resolvedCandidate = path.resolve(candidatePath)
  const resolvedParent = path.resolve(parentDir)
  const normalizedCandidate =
    process.platform === 'win32' ? resolvedCandidate.toLowerCase() : resolvedCandidate
  const normalizedParent =
    process.platform === 'win32' ? resolvedParent.toLowerCase() : resolvedParent

  const rel = path.relative(normalizedParent, normalizedCandidate)
  if (rel === '') return true
  return !rel.startsWith('..') && !path.isAbsolute(rel)
}

function realpathOrResolved(targetDir: string): string {
  try {
    if (fs.existsSync(targetDir)) {
      return fs.realpathSync(targetDir)
    }
  } catch {
    // Fall back to lexical resolution when parent does not exist yet
  }
  return path.resolve(targetDir)
}

function canonicalizePathViaNearestAncestor(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  let ancestor = resolved
  const missingSegments: string[] = []
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor)
    if (parent === ancestor) break
    missingSegments.unshift(path.basename(ancestor))
    ancestor = parent
  }
  const realAncestor = realpathOrResolved(ancestor)
  return missingSegments.length > 0 ? path.join(realAncestor, ...missingSegments) : realAncestor
}

/**
 * Strict Explorer path whitelist (Spec §5.3 & Invariant:):
 * Only permits opening safe `%APPDATA%\Gildstep` subdirectories scoped to the requested
 * role & active profile, and verifies the nearest existing path's `realpath` stays inside
 * that exact role/profile directory (blocking Windows NTFS junction escapes to sibling dirs!).
 */
export function isAllowedExplorerPath(
  targetPath: string,
  storagePaths: FolioStoragePaths,
  options?: AllowedExplorerPathOptions
): boolean {
  if (typeof targetPath !== 'string') return false
  const trimmed = targetPath.trim()
  if (trimmed.length === 0 || trimmed.includes('\0')) return false

  // Reject URL schemes (http:, file:, ms-msdt:, etc.) while allowing Windows drive letters (C:\...)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]{1,}:/.test(trimmed)) return false
  // Reject UNC network paths (\\server\share)
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) return false

  const activeProfile: ProfileId = options?.activeProfile ?? 'real'
  const allowedRoots = options?.role
    ? [resolveExplorerTargetPath(options.role, storagePaths, activeProfile)]
    : activeProfile === 'demo'
      ? [storagePaths.demoBackupsDir, storagePaths.logsDir]
      : [storagePaths.backupsDir, storagePaths.logsDir, storagePaths.dataDir]

  // Must reside inside userDataDir, NEVER securityDir, and inside the permitted role/profile root(s)
  if (!isPathInsideDirectory(trimmed, storagePaths.userDataDir)) return false
  if (isPathInsideDirectory(trimmed, storagePaths.securityDir)) return false
  if (!allowedRoots.some((root) => isPathInsideDirectory(trimmed, root))) return false

  // Invariant: Verify realpath of target (or nearest existing ancestor) stays inside the EXACT
  // permitted role/profile real root — prevents junction escape to sibling dirs like `data/` or real backups!
  let probe = path.resolve(trimmed)
  try {
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe)
      if (parent === probe) break
      probe = parent
    }
    if (fs.existsSync(probe)) {
      const realProbe = fs.realpathSync(probe)
      const realUserData = realpathOrResolved(storagePaths.userDataDir)
      const realSecurityDir = realpathOrResolved(storagePaths.securityDir)
      if (!isPathInsideDirectory(realProbe, realUserData)) {
        return false
      }
      if (isPathInsideDirectory(realProbe, realSecurityDir)) {
        return false
      }
      // Every existing root or its nearest existing ancestor must contain realProbe
      const matchesRealRoot = allowedRoots.some((root) => {
        if (fs.existsSync(root)) {
          return isPathInsideDirectory(realProbe, realpathOrResolved(root))
        }
        // If role dir doesn't exist yet, probe stopped at an ancestor — verify target itself is not a junction
        // and probe is an ancestor of root (never a sibling directory!)
        const resolvedRoot = canonicalizePathViaNearestAncestor(root)
        return isPathInsideDirectory(resolvedRoot, realProbe) || isPathInsideDirectory(realProbe, resolvedRoot)
      })
      if (!matchesRealRoot) {
        return false
      }
    }
  } catch {
    return false
  }

  return true
}

export interface DisplayWorkAreaRect {
  x: number
  y: number
  width: number
  height: number
}

export interface ResponsiveWindowBounds {
  width: number
  height: number
  minWidth: number
  minHeight: number
  x: number | undefined
  y: number | undefined
}

/**
 * Computes DPI-safe responsive initial bounds & minimum size for the Electron main window
 * so 150%/175%/200% Windows laptop displays NEVER clip the rightmost edge or block resizing (`R6-30`).
 */
export function computeResponsiveWindowBounds(
  workArea?: DisplayWorkAreaRect | null
): ResponsiveWindowBounds {
  if (
    !workArea ||
    !Number.isFinite(workArea.width) ||
    !Number.isFinite(workArea.height) ||
    !Number.isFinite(workArea.x) ||
    !Number.isFinite(workArea.y) ||
    workArea.width <= 0 ||
    workArea.height <= 0
  ) {
    return {
      width: 1280,
      height: 800,
      minWidth: 840,
      minHeight: 560,
      x: undefined,
      y: undefined
    }
  }

  const safeWorkWidth = Math.floor(workArea.width)
  const safeWorkHeight = Math.floor(workArea.height)
  const safeWorkX = Math.floor(workArea.x)
  const safeWorkY = Math.floor(workArea.y)

  const width = Math.min(safeWorkWidth, Math.min(1380, Math.max(760, safeWorkWidth - 24)))
  const height = Math.min(safeWorkHeight, Math.min(860, Math.max(560, safeWorkHeight - 24)))
  const minWidth = Math.min(width, Math.min(840, Math.max(640, safeWorkWidth)))
  const minHeight = Math.min(height, Math.min(560, Math.max(480, safeWorkHeight)))
  const x = safeWorkX + Math.max(0, Math.floor((safeWorkWidth - width) / 2))
  const y = safeWorkY + Math.max(0, Math.floor((safeWorkHeight - height) / 2))

  return { width, height, minWidth, minHeight, x, y }
}

/**
 * Clamps an existing window rectangle cleanly inside a display `workArea` after live Windows
 * DPI scaling or monitor configuration changes. Returns `null` if already within bounds.
 */
export function clampWindowBoundsToWorkArea(
  current: DisplayWorkAreaRect,
  workArea: DisplayWorkAreaRect
): DisplayWorkAreaRect | null {
  if (
    !Number.isFinite(workArea.width) ||
    !Number.isFinite(workArea.height) ||
    workArea.width <= 0 ||
    workArea.height <= 0
  ) {
    return null
  }
  const safeWorkX = Math.floor(workArea.x)
  const safeWorkY = Math.floor(workArea.y)
  const safeWorkWidth = Math.floor(workArea.width)
  const safeWorkHeight = Math.floor(workArea.height)

  const nextWidth = Math.max(1, Math.min(Math.floor(current.width), safeWorkWidth))
  const nextHeight = Math.max(1, Math.min(Math.floor(current.height), safeWorkHeight))
  const maxX = safeWorkX + safeWorkWidth - nextWidth
  const maxY = safeWorkY + safeWorkHeight - nextHeight
  const nextX = Math.max(safeWorkX, Math.min(Math.floor(current.x), maxX))
  const nextY = Math.max(safeWorkY, Math.min(Math.floor(current.y), maxY))

  if (
    nextX === Math.floor(current.x) &&
    nextY === Math.floor(current.y) &&
    nextWidth === Math.floor(current.width) &&
    nextHeight === Math.floor(current.height)
  ) {
    return null
  }

  return { x: nextX, y: nextY, width: nextWidth, height: nextHeight }
}

function getElectronScreenSafe(): Electron.Screen | null {
  try {
    const candidate = (electron as unknown as { screen?: Electron.Screen }).screen
    return candidate && typeof candidate.getPrimaryDisplay === 'function' ? candidate : null
  } catch {
    return null
  }
}

/**
 * Creates the hardened frameless main Electron BrowserWindow (Spec §5.3).
 */
export function createMainWindow(options: CreateMainWindowOptions): BrowserWindow {
  const electronScreen = getElectronScreenSafe()
  let initialWorkArea: DisplayWorkAreaRect | null = null
  try {
    initialWorkArea = electronScreen?.getPrimaryDisplay()?.workArea ?? null
  } catch {
    initialWorkArea = null
  }
  const responsiveBounds = computeResponsiveWindowBounds(initialWorkArea)

  const win = new BrowserWindow({
    width: responsiveBounds.width,
    height: responsiveBounds.height,
    minWidth: responsiveBounds.minWidth,
    minHeight: responsiveBounds.minHeight,
    ...(responsiveBounds.x !== undefined ? { x: responsiveBounds.x } : {}),
    ...(responsiveBounds.y !== undefined ? { y: responsiveBounds.y } : {}),
    frame: false,
    show: false,
    title: tShared(getAppLocale(), 'common:appName'),
    backgroundColor: resolveWindowBackgroundColor(options.theme ?? 'system'),
    icon: options.iconPath ?? undefined,
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false
    }
  })

  const handleDisplayMetricsChanged = (): void => {
    try {
      if (win.isDestroyed()) return
      if (typeof win.isMaximized === 'function' && win.isMaximized()) return
      if (typeof win.isFullScreen === 'function' && win.isFullScreen()) return
      const screenApi = getElectronScreenSafe()
      if (!screenApi || typeof win.getBounds !== 'function') return
      const currentBounds = win.getBounds()
      const display =
        (typeof screenApi.getDisplayMatching === 'function'
          ? screenApi.getDisplayMatching(currentBounds)
          : null) ?? screenApi.getPrimaryDisplay()
      const workArea = display?.workArea ?? screenApi.getPrimaryDisplay()?.workArea
      if (!workArea) return
      const updatedResponsive = computeResponsiveWindowBounds(workArea)
      if (typeof win.setMinimumSize === 'function') {
        win.setMinimumSize(updatedResponsive.minWidth, updatedResponsive.minHeight)
      }
      const clamped = clampWindowBoundsToWorkArea(currentBounds, workArea)
      if (clamped && typeof win.setBounds === 'function') {
        win.setBounds(clamped)
      }
    } catch {
      // Defensive: ignore transient display-metric race errors
    }
  }

  try {
    electronScreen?.on?.('display-metrics-changed', handleDisplayMetricsChanged)
    electronScreen?.on?.('display-removed', handleDisplayMetricsChanged)
  } catch {
    // Guarded for mocked electron.screen
  }

  attachCspHeaderPolicy(win.webContents.session, {
    isPackaged: options.isPackaged,
    devOrigin: options.devOrigin
  })

  // Deny all external popups & untrusted navigations/redirects
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  const originCheckOpts = {
    isPackaged: options.isPackaged,
    devOrigin: options.devOrigin,
    packagedRendererRoot: options.packagedRendererRoot
  }

  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedFrameOrigin(url, originCheckOpts)) {
      event.preventDefault()
    }
  })

  win.webContents.on('will-redirect', (event, url) => {
    if (!isTrustedFrameOrigin(url, originCheckOpts)) {
      event.preventDefault()
    }
  })

  win.on('blur', () => {
    if (options.shouldBlurOnUnfocus?.()) {
      options.guard.setPrivacyBlur(true)
    }
  })

  win.on('close', (event) => {
    if (!options.isQuitting() && options.shouldCloseToTray?.()) {
      event.preventDefault()
      win.hide()
    }
  })

  let didShow = false
  let loadRetries = 0
  let crashReloads = 0
  const maxLoadRetries = options.maxLoadRetries ?? 1
  const readyShowFallbackMs = options.readyShowFallbackMs ?? 3500
  const loadTarget: LoadMainWindowContentOptions = {
    isPackaged: options.isPackaged,
    devOrigin: options.devOrigin,
    rendererHtmlPath: options.rendererHtmlPath
  }

  let showFallbackTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    showFallbackTimer = null
    if (!didShow && !win.isDestroyed()) {
      didShow = true
      options.onSafeLog?.('window_show_fallback', 'READY_TO_SHOW_TIMEOUT')
      win.show()
    }
  }, readyShowFallbackMs)

  const clearShowFallbackTimer = (): void => {
    if (showFallbackTimer !== null) {
      clearTimeout(showFallbackTimer)
      showFallbackTimer = null
    }
  }

  win.once('ready-to-show', () => {
    clearShowFallbackTimer()
    if (!didShow && !win.isDestroyed()) {
      didShow = true
      win.show()
    }
  })

  win.on('closed', () => {
    clearShowFallbackTimer()
    try {
      electronScreen?.removeListener?.('display-metrics-changed', handleDisplayMetricsChanged)
      electronScreen?.removeListener?.('display-removed', handleDisplayMetricsChanged)
    } catch {
      // Ignore cleanup errors on mocked screen
    }
  })

  win.on('unresponsive', () => {
    options.onSafeLog?.('renderer_unresponsive', 'UNRESPONSIVE')
  })

  win.webContents.on(
    'did-fail-load',
    (_event, errorCode: number, _errorDescription: string, _validatedUrl: string, isMainFrame: boolean) => {
      // Ignore benign ERR_ABORTED (-3) or sub-frame cancellations
      if (errorCode === -3 || isMainFrame === false) return
      options.onSafeLog?.('renderer_did_fail_load', String(errorCode))
      if (win.isDestroyed() || options.isQuitting()) return
      if (loadRetries < maxLoadRetries) {
        loadRetries += 1
        setTimeout(() => {
          if (!win.isDestroyed() && !options.isQuitting()) {
            void loadMainWindowContent(win, loadTarget)
          }
        }, 400)
      } else {
        void Promise.resolve(win.loadURL(buildRendererLoadFallbackDataUrl(errorCode))).catch(
          () => undefined
        )
        if (!didShow) {
          clearShowFallbackTimer()
          didShow = true
          win.show()
        }
      }
    }
  )

  win.webContents.on('render-process-gone', (_event, details: { reason?: string }) => {
    const reason = details?.reason ?? 'unknown'
    options.onSafeLog?.('renderer_process_gone', reason)
    if (reason === 'clean-exit' || win.isDestroyed() || options.isQuitting()) return
    if (crashReloads < 2) {
      crashReloads += 1
      setTimeout(() => {
        if (!win.isDestroyed() && !options.isQuitting()) {
          void loadMainWindowContent(win, loadTarget)
          if (!win.isVisible()) win.show()
        }
      }, 300)
    }
  })

  // Support both Electron 35+ Event<WebContentsConsoleMessageEventParams> and legacy signature
  ;(win.webContents as unknown as { on: (ev: string, fn: (...args: unknown[]) => void) => void }).on(
    'console-message',
    (...args: unknown[]) => {
      let isError = false
      let rawMessage = ''
      if (args.length === 1 && typeof args[0] === 'object' && args[0] !== null) {
        const params = args[0] as { level?: string | number; message?: string }
        isError = params.level === 'error' || params.level === 3
        rawMessage = typeof params.message === 'string' ? params.message : ''
      } else {
        const level = args[1]
        isError = level === 3 || level === 'error'
        rawMessage = typeof args[2] === 'string' ? args[2] : ''
      }
      if (isError) {
        options.onSafeLog?.('renderer_console_error', classifySafeConsoleErrorCode(rawMessage))
      }
    }
  )

  if (!options.deferLoad) {
    void loadMainWindowContent(win, loadTarget)
  }

  return win
}

function resolveTrayLabel(
  locale: AppLocale,
  key: string,
  fallbackZh: string,
  fallbackEn: string
): string {
  const translated = tShared(locale, key)
  const bareKey = key.includes(':') ? key.slice(key.indexOf(':') + 1) : key
  if (!translated || translated === key || translated === bareKey) {
    return locale === 'en' ? fallbackEn : fallbackZh
  }
  return translated
}

/**
 * C13: Formats Windows System Tray portfolio summary strictly respecting lock & Privacy Mask.
 * Guarantees ZERO canary digits (`8362517`) leak to tray tooltip or context menu when masked or locked.
 */
export function formatTraySummaryLine(
  summary: TrayPortfolioSummary | null,
  guardStatus: { isLocked: boolean; privacyBlur: boolean },
  locale: AppLocale = getAppLocale()
): string | null {
  if (!summary) return null
  if (guardStatus.isLocked || guardStatus.privacyBlur || summary.privacyBlur) {
    return locale === 'en' ? 'Amounts Hidden' : '金额已隐藏'
  }
  const total = summary.totalText.trim()
  const rawPnl = summary.todayPnlText.trim()
  const qdii = summary.qdiiEstimateText?.trim() ?? ''
  const qdiiSession = summary.qdiiSessionLabel?.trim() ?? ''

  if (!total && !qdii) return null

  const parts: string[] = []
  if (total) {
    // Honest unavailable daily change renders as "—" instead of fake zero fallback
    const pnlDisplay = rawPnl || '—'
    parts.push(
      locale === 'en'
        ? `Total ${total} · Today ${pnlDisplay}`
        : `总资产 ${total} · 今日 ${pnlDisplay}`
    )
  }
  if (qdii) {
    const qLabel = qdiiSession ? `${qdii} (${qdiiSession})` : qdii
    parts.push(locale === 'en' ? `QDII Est ${qLabel}` : `QDII参考 ${qLabel}`)
  }
  return parts.join(' · ')
}

/**
 * Pure Tray menu template builder gated strictly through `SecurityGuard` (Spec §5.3).
 */
export function buildTrayMenuTemplate(
  deps: TrayMenuDependencies,
  locale: AppLocale = getAppLocale(),
  summary: TrayPortfolioSummary | null = null
): MenuItemConstructorOptions[] {
  const status = deps.guard.getStatus()
  const isLocked = status.isLocked
  const canRefreshQuotes =
    !isLocked &&
    deps.guard.getDbHealth() === 'healthy' &&
    deps.guard.getWriteGate() === 'open'
  const canQuickRecord =
    !isLocked &&
    deps.guard.getDbHealth() === 'healthy' &&
    deps.guard.getWriteGate() === 'open'
  const canLock = status.isLockEnabled && !isLocked
  const summaryLine = formatTraySummaryLine(summary, status, locale)

  return [
    ...(summaryLine
      ? [
          {
            label: summaryLine,
            enabled: false
          } as MenuItemConstructorOptions,
          { type: 'separator' } as MenuItemConstructorOptions
        ]
      : []),
    {
      label: tShared(locale, 'common:open'),
      click: () => {
        deps.onShowWindow()
      }
    },
    {
      label: tShared(locale, 'common:privacy'),
      type: 'checkbox',
      checked: status.privacyBlur,
      enabled: !isLocked,
      click: () => {
        if (!deps.guard.isLocked()) {
          if (deps.onTogglePrivacy) {
            deps.onTogglePrivacy()
          } else {
            deps.guard.setPrivacyBlur(!deps.guard.isPrivacyBlurred())
          }
        }
      }
    },
    {
      label: tShared(locale, 'common:quotes'),
      enabled: canRefreshQuotes,
      click: () => {
        if (
          !deps.guard.isLocked() &&
          deps.guard.getDbHealth() === 'healthy' &&
          deps.guard.getWriteGate() === 'open'
        ) {
          deps.onRefreshQuotes()
        }
      }
    },
    {
      label: resolveTrayLabel(locale, 'common:quickRecord', '快速记一笔', 'Quick Record Trade'),
      enabled: canQuickRecord,
      click: () => {
        if (
          !deps.guard.isLocked() &&
          deps.guard.getDbHealth() === 'healthy' &&
          deps.guard.getWriteGate() === 'open'
        ) {
          if (deps.onQuickRecord) {
            deps.onQuickRecord()
          } else {
            deps.onShowWindow()
          }
        }
      }
    },
    {
      label: tShared(locale, 'common:lock'),
      enabled: canLock,
      click: () => {
        if (deps.guard.getStatus().isLockEnabled && !deps.guard.isLocked()) {
          deps.guard.lock()
          deps.onLockApp?.()
        }
      }
    },
    { type: 'separator' },
    {
      label: tShared(locale, 'common:quit'),
      click: () => {
        deps.onRequestQuit()
      }
    }
  ]
}

/**
 * Creates the Windows system tray icon & live security-aware context menu.
 */
export function createAppTray(options: CreateAppTrayOptions): AppTrayHandle {
  const icon =
    options.iconPath && fs.existsSync(options.iconPath)
      ? nativeImage.createFromPath(options.iconPath)
      : nativeImage.createEmpty()

  const tray = new Tray(icon)
  let currentSummary: TrayPortfolioSummary | null = null

  const refreshMenu = (): void => {
    const locale = getAppLocale()
    const appName = tShared(locale, 'common:appName')
    const summaryLine = formatTraySummaryLine(currentSummary, options.guard.getStatus(), locale)
    tray.setToolTip(summaryLine ? `${appName} — ${summaryLine}` : appName)
    const template = buildTrayMenuTemplate(options, locale, currentSummary)
    tray.setContextMenu(Menu.buildFromTemplate(template))
  }

  tray.on('click', () => {
    options.onShowWindow()
  })
  tray.on('double-click', () => {
    options.onShowWindow()
  })

  refreshMenu()

  const unsubLock = options.guard.onLockStateChanged(() => {
    if (options.guard.isLocked()) {
      currentSummary = null
    }
    refreshMenu()
  })
  const unsubPrivacy = options.guard.onPrivacyBlurChanged(() => {
    // Immediately scrub cached monetary/QDII figures when Privacy Mask activates!
    if (options.guard.isPrivacyBlurred()) {
      currentSummary = null
    }
    refreshMenu()
  })

  return {
    tray,
    refreshMenu,
    updateSummary: (summary) => {
      if (!summary || options.guard.isLocked() || options.guard.isPrivacyBlurred() || summary.privacyBlur) {
        currentSummary = summary
          ? { totalText: '', todayPnlText: '', qdiiEstimateText: null, qdiiSessionLabel: null, privacyBlur: true }
          : null
      } else {
        currentSummary = summary
      }
      refreshMenu()
    },
    destroy: () => {
      currentSummary = null
      unsubLock()
      unsubPrivacy()
      if (!tray.isDestroyed()) {
        tray.destroy()
      }
    }
  }
}

/**
 * Wires Electron `powerMonitor` (`lock-screen`, `suspend`) and configurable idle-time auto-lock
 * into `SecurityGuard` (Spec §5.3).
 */
export function wirePowerAndIdleLock(options: WirePowerAndIdleLockOptions): () => void {
  const pm: PowerMonitorLike = options.powerMonitor ?? powerMonitor
  const setIntervalFn = options.setIntervalFn ?? setInterval
  const clearIntervalFn = options.clearIntervalFn ?? clearInterval
  const pollIntervalMs = Math.max(1_000, options.pollIntervalMs ?? 15_000)

  const handleLockOrSleep = (): void => {
    // OS transitions revoke MCP even when the app has no PIN or sleep locking is off,
    // and resolves lazy-materialized McpService via getter when present.
    const activeMcp = options.getMcpService ? options.getMcpService() : options.mcpService
    activeMcp?.invalidateTokensOnContextChange('lock')
    try {
      options.guard.handleSystemLockOrSleep(options.getSettings().lockOnSystemSleep)
    } finally {
      options.onPowerLockOrSuspend?.()
    }
  }

  const handleResume = (): void => {
    options.onSystemResume?.()
  }

  pm.on('lock-screen', handleLockOrSleep)
  pm.on('suspend', handleLockOrSleep)
  pm.on('resume', handleResume)

  const timer = setIntervalFn(() => {
    const { autoLockIdleMinutes } = options.getSettings()
    if (autoLockIdleMinutes <= 0) return
    const status = options.guard.getStatus()
    if (!status.isLockEnabled || status.isLocked) return

    const idleSeconds = pm.getSystemIdleTime()
    if (idleSeconds >= autoLockIdleMinutes * 60) {
      options.guard.lock()
    }
  }, pollIntervalMs)

  return () => {
    pm.removeListener('lock-screen', handleLockOrSleep)
    pm.removeListener('suspend', handleLockOrSleep)
    pm.removeListener('resume', handleResume)
    clearIntervalFn(timer)
  }
}

export interface MacApplicationMenuDeps {
  appName?: string
  locale?: AppLocale
  onOpenSettings: () => void
  onRequestQuit: () => void
  onTogglePrivacy?: () => void
  onRefreshQuotes?: () => void
}

/**
 * Pure macOS application menu template builder (Cmd+, Settings, Cmd+Q Quit, Cmd+W Close,
 * standard Edit / View / Window roles). Never alters Windows framing/menu behavior.
 */
export function buildMacApplicationMenuTemplate(
  deps: MacApplicationMenuDeps
): MenuItemConstructorOptions[] {
  const locale = deps.locale ?? getAppLocale()
  const isZh = locale === 'zh-CN'
  const appName = deps.appName?.trim() || tShared(locale, 'common:appName')

  return [
    {
      label: appName,
      submenu: [
        { role: 'about', label: isZh ? `关于 ${appName}` : `About ${appName}` },
        { type: 'separator' },
        {
          label: isZh ? '设置…' : 'Settings…',
          accelerator: 'Command+,',
          click: () => deps.onOpenSettings()
        },
        ...(deps.onTogglePrivacy
          ? [
              {
                label: isZh ? '切换隐私遮罩' : 'Toggle Privacy Mask',
                accelerator: 'Command+Shift+P',
                click: () => deps.onTogglePrivacy?.()
              } as MenuItemConstructorOptions
            ]
          : []),
        ...(deps.onRefreshQuotes
          ? [
              {
                label: isZh ? '刷新行情' : 'Refresh Quotes',
                accelerator: 'Command+R',
                click: () => deps.onRefreshQuotes?.()
              } as MenuItemConstructorOptions
            ]
          : []),
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: isZh ? `隐藏 ${appName}` : `Hide ${appName}` },
        { role: 'hideOthers', label: isZh ? '隐藏其他' : 'Hide Others' },
        { role: 'unhide', label: isZh ? '全部显示' : 'Show All' },
        { type: 'separator' },
        {
          label: isZh ? `退出 ${appName}` : `Quit ${appName}`,
          accelerator: 'Command+Q',
          click: () => deps.onRequestQuit()
        }
      ]
    },
    {
      label: isZh ? '编辑' : 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: isZh ? '视图' : 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: isZh ? '窗口' : 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'close', accelerator: 'Command+W' },
        { role: 'front' }
      ]
    }
  ]
}

export function installMacApplicationMenu(
  deps: MacApplicationMenuDeps,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (platform !== 'darwin') return false
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMacApplicationMenuTemplate(deps)))
  return true
}
