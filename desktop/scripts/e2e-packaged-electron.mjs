#!/usr/bin/env node
// Standalone Built Electron Business E2E Suite for Gildstep (Playwright).
//
// Security & Fuses Architecture Note:
// - The packaged Windows executable (`release/win-unpacked/Gildstep.exe`) intentionally ships with
//   Electron Fuses hardened (`RunAsNode=false`, `EnableNodeOptionsEnvironmentVariable=false`,
//   `EnableNodeCliInspectArguments=false`, `OnlyLoadAppFromAsar=true`, `EnableCookieEncryption=true`).
// - Because `EnableNodeCliInspectArguments=false` intentionally blocks Playwright's `_electron.launch`
//   `--inspect` attachment flag (which must NEVER be weakened), this suite launches the exact built
//   production bundle (`out/main/index.js` + `out/preload/index.js` + `out/renderer/index.html`)
//   against the local Electron runtime in an isolated temp userData / APPDATA / USERPROFILE directory
//   (`mode=built_electron_bundle`), while `npm run smoke:packaged` independently verifies the fused
//   `release/win-unpacked/Gildstep.exe` artifact, ASAR integrity, SQLite WAL/VACUUM INTO, and startup.
//
// Covers 5 real end-to-end journeys with zero live external network dependency:
//   1. Cold Boot & Health (non-blank shell, 0 pageerror, 0 fatal console.error, Overview loads)
//   2. Profile Switch & Privacy Mask (`P` shortcut, masked placeholders, zero currency leaks)
//   3. Lazy-Loaded Views, Annual Attribution Panel & v1.7.0 Cross-Asset Context (Holdings, Rebalance -> Attribution,
//      period switch, privacy mask `***`, Copy Markdown, Export CSV, Market Intel + Cross-Asset Context Card, Settings)
//   4. Settings Subsystems (Broker Sync IBKR/Schwab/Firstrade + watcher toggle, App Updater, MCP/Agent)
//   5. PIN Setup -> Lock -> Unlock Round-Trip (sensitive content hidden on lock, clean restore on unlock)

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DESKTOP_ROOT = path.resolve(__dirname, '..')
const DEFAULT_OUT_DIR = path.join(DESKTOP_ROOT, 'out')
const DEFAULT_TIMEOUT_MS = 30_000
const MODE = 'built_electron_bundle'
const TOTAL_JOURNEYS = 6

const REQUIRED_BUILT_FILES = [
  path.join('main', 'index.js'),
  path.join('preload', 'index.js'),
  path.join('renderer', 'index.html')
]

// Matches formatted currency figures across both zh-CN symbols ("¥123,456.78", "$12,345", "HK$1,200.00")
// and en-US ISO prefixes ("CNY 123,456.78", "USD 12,345.00", "HKD 1,200.00", "JPY 50,000").
const UNMASKED_CURRENCY_RE =
  /(?:(?:HK\$|US\$|CN¥|JP¥|[¥￥$€£])\s?|\b(?:CNY|USD|HKD|JPY|KRW|EUR|GBP|SGD|AUD|CAD|CHF|TWD)\s+)\d[\d,]*(?:\.\d+)?/
const DEFAULT_MASK_DOTS = '••••••'
const ATTRIBUTION_MASK_STARS = '***'
const TEST_PIN = '123456'
const OHLCV_PRICE_SCALE = 1_000_000

/**
 * Seeds deterministic offline daily OHLCV bars into `<userData>/cache/market-cache.db`
 * so Quant Lab 22-strategy evaluation, multi-factor screening (`Why Selected` / `Why Now`),
 * and K-Line technical panels work 100% deterministically with zero external network calls.
 */
function seedOfflineMarketCacheDb(userDataDir) {
  const cacheDir = path.join(userDataDir, 'cache')
  fs.mkdirSync(cacheDir, { recursive: true })
  const dbPath = path.join(cacheDir, 'market-cache.db')
  const db = new DatabaseSync(dbPath, { timeout: 5000 })
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS cache_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ohlcv_bars (
        market TEXT NOT NULL,
        symbol TEXT NOT NULL,
        adj_mode TEXT NOT NULL CHECK (adj_mode IN ('none', 'qfq', 'hfq')),
        bar_date TEXT NOT NULL,
        open_scaled INTEGER NOT NULL,
        high_scaled INTEGER NOT NULL,
        low_scaled INTEGER NOT NULL,
        close_scaled INTEGER NOT NULL,
        adj_close_scaled INTEGER,
        volume REAL,
        turnover_minor INTEGER,
        turnover_rate_pct REAL,
        bar_status TEXT NOT NULL DEFAULT 'confirmed',
        currency TEXT NOT NULL,
        source TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        PRIMARY KEY (market, symbol, adj_mode, bar_date)
      );
      CREATE INDEX IF NOT EXISTS idx_ohlcv_bars_lookup
        ON ohlcv_bars (market, symbol, adj_mode, bar_date DESC);
      CREATE TABLE IF NOT EXISTS market_calendars (
        market TEXT NOT NULL,
        trade_date TEXT NOT NULL,
        source TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (market, trade_date)
      );
      CREATE TABLE IF NOT EXISTS cache_sync_meta (
        market TEXT NOT NULL,
        symbol TEXT NOT NULL,
        adj_mode TEXT NOT NULL CHECK (adj_mode IN ('none', 'qfq', 'hfq')),
        last_bar_date TEXT,
        bar_count INTEGER NOT NULL DEFAULT 0,
        last_synced_at TEXT,
        source TEXT,
        last_error TEXT,
        PRIMARY KEY (market, symbol, adj_mode)
      );
    `)
    const nowIso = new Date().toISOString()
    db.prepare(
      `INSERT OR REPLACE INTO cache_meta (key, value, updated_at) VALUES ('schema_version', '1', ?)`
    ).run(nowIso)
    db.prepare(
      `INSERT OR IGNORE INTO cache_meta (key, value, updated_at) VALUES ('created_at', ?, ?)`
    ).run(nowIso, nowIso)

    // Generate 190 deterministic weekday dates ending yesterday
    const dates = []
    const cursor = new Date()
    cursor.setUTCHours(12, 0, 0, 0)
    cursor.setUTCDate(cursor.getUTCDate() - 1)
    while (dates.length < 190) {
      const dow = cursor.getUTCDay()
      if (dow !== 0 && dow !== 6) {
        const y = cursor.getUTCFullYear()
        const m = String(cursor.getUTCMonth() + 1).padStart(2, '0')
        const d = String(cursor.getUTCDate()).padStart(2, '0')
        dates.push(`${y}-${m}-${d}`)
      }
      cursor.setUTCDate(cursor.getUTCDate() - 1)
    }
    dates.reverse()

    const specs = [
      { market: 'CN_A', symbol: '600519', currency: 'CNY', base: 1440, drift: 0.00055, vol: 2_800_000, breakout: true },
      { market: 'HK', symbol: '00700', currency: 'HKD', base: 372, drift: 0.00075, vol: 14_500_000, breakout: true },
      { market: 'US', symbol: 'AAPL', currency: 'USD', base: 205, drift: 0.00065, vol: 48_000_000, breakout: true },
      { market: 'CN_ETF', symbol: '510300', currency: 'CNY', base: 3.74, drift: 0.00048, vol: 95_000_000, breakout: false },
      { market: 'US', symbol: 'VOO', currency: 'USD', base: 510, drift: 0.00042, vol: 4_200_000, breakout: false }
    ]

    const insertBar = db.prepare(`
      INSERT OR REPLACE INTO ohlcv_bars (
        market, symbol, adj_mode, bar_date, open_scaled, high_scaled, low_scaled, close_scaled,
        adj_close_scaled, volume, turnover_minor, turnover_rate_pct, bar_status, currency, source, fetched_at
      ) VALUES (?, ?, 'qfq', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'confirmed', ?, 'offline_e2e_seed', ?)
    `)
    const insertMeta = db.prepare(`
      INSERT OR REPLACE INTO cache_sync_meta (
        market, symbol, adj_mode, last_bar_date, bar_count, last_synced_at, source, last_error
      ) VALUES (?, ?, 'qfq', ?, ?, ?, 'offline_e2e_seed', NULL)
    `)

    db.exec('BEGIN')
    try {
      for (const spec of specs) {
        let price = spec.base
        for (let i = 0; i < dates.length; i += 1) {
          const wave = Math.sin(i * 0.23) * 0.0042 + Math.cos(i * 0.11) * 0.0021
          const lateBoost = spec.breakout && i >= dates.length - 4 ? 0.011 : 0
          const open = price
          const close = Math.max(0.1, open * (1 + spec.drift + wave + lateBoost))
          const high = Math.max(open, close) * 1.008
          const low = Math.min(open, close) * 0.992
          const volume =
            spec.breakout && i >= dates.length - 3
              ? spec.vol * 2.15
              : spec.vol * (0.85 + ((i * 17) % 30) / 100)
          insertBar.run(
            spec.market,
            spec.symbol,
            dates[i],
            Math.round(open * OHLCV_PRICE_SCALE),
            Math.round(high * OHLCV_PRICE_SCALE),
            Math.round(low * OHLCV_PRICE_SCALE),
            Math.round(close * OHLCV_PRICE_SCALE),
            Math.round(close * OHLCV_PRICE_SCALE),
            Math.round(volume),
            spec.currency,
            nowIso
          )
          price = close
        }
        insertMeta.run(spec.market, spec.symbol, dates[dates.length - 1], dates.length, nowIso)
      }
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  } finally {
    db.close()
  }
}

function printUsage() {
  console.log(
    [
      'Usage: node scripts/e2e-packaged-electron.mjs [options]',
      '',
      'Options:',
      `  --out-dir <path>     Path to built out/ directory (default: ${DEFAULT_OUT_DIR})`,
      `  --timeout-ms <ms>    Per-step timeout in milliseconds (default: ${DEFAULT_TIMEOUT_MS})`,
      '  --verbose            Print detailed per-journey progress logs',
      '  -h, --help           Show this help message'
    ].join('\n')
  )
}

function parseCliArgs(argv) {
  let outDir = DEFAULT_OUT_DIR
  let timeoutMs = DEFAULT_TIMEOUT_MS
  let verbose = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      return { help: true, outDir, timeoutMs, verbose }
    }
    if (arg === '--verbose') {
      verbose = true
      continue
    }
    if (arg === '--out-dir') {
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) {
        throw new Error('Missing value for --out-dir')
      }
      outDir = path.resolve(next)
      i += 1
      continue
    }
    if (arg.startsWith('--out-dir=')) {
      const val = arg.slice('--out-dir='.length).trim()
      if (!val) throw new Error('Missing value for --out-dir=')
      outDir = path.resolve(val)
      continue
    }
    if (arg === '--timeout-ms') {
      const next = argv[i + 1]
      const parsed = Number(next)
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --timeout-ms value: ${String(next)}`)
      }
      timeoutMs = Math.trunc(parsed)
      i += 1
      continue
    }
    if (arg.startsWith('--timeout-ms=')) {
      const parsed = Number(arg.slice('--timeout-ms='.length))
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --timeout-ms value: ${arg}`)
      }
      timeoutMs = Math.trunc(parsed)
      continue
    }
    throw new Error(`Unknown CLI argument: ${arg}`)
  }

  return { help: false, outDir, timeoutMs, verbose }
}

function assertBuiltBundle(outDir) {
  for (const rel of REQUIRED_BUILT_FILES) {
    const fullPath = path.join(outDir, rel)
    let stat
    try {
      stat = fs.statSync(fullPath)
    } catch {
      throw new Error(
        `Required built bundle file missing: ${fullPath} (run "npm run build" in desktop/ first)`
      )
    }
    if (!stat.isFile() || stat.size <= 0) {
      throw new Error(`Required built bundle file is empty or invalid: ${fullPath}`)
    }
  }
}

function assertCondition(condition, message) {
  if (!condition) {
    throw new Error(message)
  }
}

function killProcessTreeSync(pid) {
  if (typeof pid !== 'number' || pid <= 0) return
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT
    const taskkill = systemRoot
      ? path.join(systemRoot, 'System32', 'taskkill.exe')
      : 'taskkill.exe'
    try {
      const killer = spawn(taskkill, ['/PID', String(pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore'
      })
      killer.on('error', () => undefined)
    } catch {
      // ignore
    }
  } else {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // already exited
    }
  }
}

async function waitForProcessExit(child, timeoutMs) {
  if (!child) return { exited: true, code: 0, signal: null }
  if (child.exitCode !== null || child.signalCode !== null) {
    return { exited: true, code: child.exitCode, signal: child.signalCode }
  }
  return new Promise((resolve) => {
    let settled = false
    const done = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      done({ exited: false, code: null, signal: null })
    }, timeoutMs)
    child.once('exit', (code, signal) => {
      done({ exited: true, code, signal })
    })
  })
}

async function removeTempDirWithRetry(dirPath) {
  const maxAttempts = 15
  let lastError = null
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true })
      if (!fs.existsSync(dirPath)) return { removed: true, error: null }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
    await new Promise((r) => setTimeout(r, 150 * attempt))
  }
  return { removed: !fs.existsSync(dirPath), error: lastError }
}

async function waitForMainReady(page, navId, timeoutMs) {
  const navBtn = page.locator(`[data-nav-id="${navId}"]`)
  await navBtn.waitFor({ state: 'visible', timeout: timeoutMs })
  if ((await navBtn.getAttribute('aria-current')) !== 'page') {
    await navBtn.click()
  }
  await page.locator(`[data-nav-id="${navId}"][aria-current="page"]`).waitFor({
    state: 'visible',
    timeout: timeoutMs
  })
  // Wait for any lazy ViewLoadingSkeleton to settle if mounted
  const mainEl = page.locator('main')
  await mainEl.waitFor({ state: 'visible', timeout: timeoutMs })
}

async function focusWindowAndBlurEditable(electronApp, page) {
  await electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win && !win.isDestroyed()) {
      win.show()
      win.focus()
    }
  })
  await page.bringToFront()
  await page.evaluate(() => {
    const active = document.activeElement
    if (active && active instanceof HTMLElement && active !== document.body) {
      active.blur()
    }
  })
}

async function main() {
  const startedAt = Date.now()
  const { help, outDir, timeoutMs, verbose } = parseCliArgs(process.argv.slice(2))
  if (help) {
    printUsage()
    process.exit(0)
  }

  const log = (msg) => {
    if (verbose) {
      console.log(`[e2e] ${msg}`)
    }
  }

  assertBuiltBundle(outDir)

  const tempRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-e2e-'))
  const tempAppDataDir = path.join(tempRootDir, 'appdata')
  const tempUserDataDir = path.join(tempRootDir, 'userData')
  const tempDownloadDir = path.join(tempRootDir, 'downloads')
  fs.mkdirSync(tempAppDataDir, { recursive: true })
  fs.mkdirSync(tempUserDataDir, { recursive: true })
  fs.mkdirSync(tempDownloadDir, { recursive: true })

  const screenshotDir = process.env.GILDSTEP_E2E_SCREENSHOT_DIR
    ? path.resolve(process.env.GILDSTEP_E2E_SCREENSHOT_DIR)
    : null
  if (screenshotDir) {
    fs.mkdirSync(screenshotDir, { recursive: true })
  }

  // If caller sets GILDSTEP_LOCALE (e.g. dual-locale CI/L3 runs), seed locale-config.json
  // instead of pinning the immutable env override so the live 1-click sidebar locale toggle
  // can be genuinely exercised end-to-end and switched back to the target locale.
  const requestedLocale =
    process.env.GILDSTEP_LOCALE === 'en' || process.env.GILDSTEP_LOCALE === 'zh-CN'
      ? process.env.GILDSTEP_LOCALE
      : null
  if (requestedLocale) {
    fs.writeFileSync(
      path.join(tempUserDataDir, 'locale-config.json'),
      JSON.stringify({ preference: requestedLocale }) + '\n',
      'utf8'
    )
  }

  const childEnv = {
    ...process.env,
    GILDSTEP_USER_DATA_DIR: tempUserDataDir,
    GILDSTEP_USER_DATA: tempUserDataDir,
    GILDSTEP_DISABLE_GPU: '1',
    APPDATA: tempAppDataDir,
    ...(process.platform !== 'win32'
      ? {
          XDG_CONFIG_HOME: tempAppDataDir,
          XDG_DATA_HOME: tempAppDataDir
        }
      : {})
  }
  delete childEnv.GILDSTEP_LOCALE
  delete childEnv.ELECTRON_RENDERER_URL
  delete childEnv.GILDSTEP_STEP0_PROBE
  delete childEnv.GILDSTEP_STEP0_OUT
  delete childEnv.ELECTRON_RUN_AS_NODE

  const mainEntryPath = path.join(outDir, 'main', 'index.js')
  const launchArgs = [mainEntryPath]
  if (process.platform === 'linux') {
    launchArgs.unshift('--no-sandbox', '--disable-gpu-sandbox')
  }

  const pageErrors = []
  const consoleErrors = []
  let electronApp = null
  let childProcess = null
  let exitPromise = null
  let journeysPassed = 0
  let savedHostClipboardText = null
  let didModifyClipboard = false

  const assertZeroRuntimeErrors = (phase) => {
    if (pageErrors.length > 0) {
      throw new Error(`${phase}: encountered ${pageErrors.length} uncaught pageerror(s): ${pageErrors.join(' | ')}`)
    }
    if (consoleErrors.length > 0) {
      throw new Error(
        `${phase}: encountered ${consoleErrors.length} unexpected console.error(s): ${consoleErrors.join(' | ')}`
      )
    }
  }

  try {
    // -----------------------------------------------------------------------
    // Journey 1 — Cold Boot & Health
    // -----------------------------------------------------------------------
    log('Journey 1: launching built Electron bundle in isolated temp directory...')
    electronApp = await electron.launch({
      args: launchArgs,
      cwd: DESKTOP_ROOT,
      env: childEnv,
      timeout: timeoutMs
    })
    childProcess = electronApp.process()
    exitPromise = new Promise((resolve) => {
      if (!childProcess) {
        resolve({ code: 0, signal: null })
        return
      }
      childProcess.once('exit', (code, signal) => resolve({ code, signal }))
    })

    const attachWindowListeners = (page) => {
      page.on('pageerror', (err) => {
        pageErrors.push(err instanceof Error ? err.message : String(err))
      })
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          consoleErrors.push(msg.text())
        }
      })
    }

    electronApp.on('window', (page) => {
      attachWindowListeners(page)
    })

    const win = await electronApp.firstWindow({ timeout: timeoutMs })
    win.setDefaultTimeout(timeoutMs)

    if (screenshotDir) {
      await electronApp.evaluate(({ BrowserWindow }) => {
        const bw = BrowserWindow.getAllWindows()[0]
        if (bw && !bw.isDestroyed()) {
          bw.unmaximize()
          bw.setContentSize(1440, 900)
          bw.center()
        }
      })
      // Keep the renderer coupled to the native window during the narrow-viewport checks.
    }

    const captureVerificationScreenshot = async (filename) => {
      if (!screenshotDir) return
      // Clear any transient E2E action toasts so screenshots show clean unobstructed surfaces
      await win.evaluate(() => {
        const closeBtns = document.querySelectorAll('[aria-live="polite"] [role="status"] button')
        closeBtns.forEach((btn) => {
          if (btn instanceof HTMLButtonElement && btn.getAttribute('data-testid') !== 'toast-action-btn') {
            btn.click()
          }
        })
      })
      const targetPath = path.join(screenshotDir, filename)
      await win.waitForTimeout(250)
      await win.screenshot({ path: targetPath, animations: 'disabled' })
      log(`Saved verification screenshot: ${targetPath}`)
    }

    await win.waitForLoadState('domcontentloaded', { timeout: timeoutMs })
    await win.locator('[data-nav-id="overview"]').waitFor({ state: 'visible', timeout: timeoutMs })

    // Seed offline daily OHLCV bars AFTER Electron/Chromium initializes `<userData>/cache/`
    // so Windows case-insensitive Chromium Cache startup never clears `market-cache.db`.
    seedOfflineMarketCacheDb(tempUserDataDir)

    const loadedUrl = win.url()
    assertCondition(
      loadedUrl.toLowerCase().endsWith('/out/renderer/index.html'),
      `Expected renderer URL to end with /out/renderer/index.html, got: ${loadedUrl}`
    )

    const bodyText = (await win.locator('body').innerText()).trim()
    assertCondition(bodyText.length > 80, `Expected non-blank app shell, got body length ${bodyText.length}`)

    // Zero-Demo cold boot invariant: NEVER render legacy demo banners or lock screen on fresh boot
    assertCondition(
      (await win.locator('[data-testid="demo-profile-banner"]').count()) === 0,
      'Unexpected legacy demo-profile-banner in Gildstep v1.0.0'
    )
    assertCondition(
      (await win.locator('[data-testid="overview-demo-welcome-strip"]').count()) === 0,
      'Unexpected legacy overview-demo-welcome-strip in Gildstep v1.0.0'
    )
    assertCondition(
      (await win.locator('[data-testid="lock-screen"]').count()) === 0,
      'Unexpected LockScreen on fresh cold boot'
    )

    // Gildstep Round 6 3-section everyday sidebar: 5 primary + 2 Market & Tools + Settings (Pro Mode OFF by default)
    const defaultNavIds = await win
      .locator('[data-nav-id]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-nav-id')))
    assertCondition(
      JSON.stringify(defaultNavIds) ===
        JSON.stringify([
          'overview',
          'holdings',
          'journal',
          'returns',
          'plan',
          'market',
          'tools',
          'settings'
        ]),
      `Unexpected default sidebar nav IDs: ${JSON.stringify(defaultNavIds)}`
    )

    // K2 aesthetic defaults: dark theme, pine-champagne palette, comfortable density, responsive sidebar
    const initialTokens = await win.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      themePalette: document.documentElement.dataset.themePalette,
      density: document.documentElement.dataset.density,
      accentPreset: document.documentElement.dataset.accentPreset,
      innerWidth: window.innerWidth,
      sidebarCollapsed: document.querySelector('aside')?.getAttribute('data-collapsed')
    }))
    assertCondition(
      initialTokens.theme === 'dark',
      `Expected default theme 'dark', got '${String(initialTokens.theme)}'`
    )
    assertCondition(
      initialTokens.themePalette === 'pine-champagne',
      `Expected default themePalette 'pine-champagne', got '${String(initialTokens.themePalette)}'`
    )
    assertCondition(
      initialTokens.density === 'comfortable',
      `Expected default density 'comfortable', got '${String(initialTokens.density)}'`
    )
    const expectedSidebarCollapsed = initialTokens.innerWidth < 1140 ? 'true' : 'false'
    assertCondition(
      initialTokens.sidebarCollapsed === expectedSidebarCollapsed,
      `Expected responsive sidebar (data-collapsed="${expectedSidebarCollapsed}" for innerWidth=${String(initialTokens.innerWidth)}), got '${String(initialTokens.sidebarCollapsed)}'`
    )
    assertCondition(
      initialTokens.accentPreset === 'brass',
      `Expected default accentPreset 'brass', got '${String(initialTokens.accentPreset)}'`
    )

    // B02: Slim TitleBar + WorkspaceContextHeader (honest storage badge, never "仅本机离线")
    await win.locator('[data-testid="titlebar-search-btn"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="workspace-context-header"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="workspace-quote-status"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const headerText = await win.locator('[data-testid="workspace-context-header"]').innerText()
    assertCondition(
      !headerText.includes('仅本机离线'),
      `Unexpected misleading "仅本机离线" text in WorkspaceContextHeader: ${headerText}`
    )

    await win.locator('header').first().waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('aside').first().waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('main').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('footer').waitFor({ state: 'visible', timeout: timeoutMs })

    // Local AI Copilot slide-out drawer collapsed on cold boot
    assertCondition(
      (await win.locator('[data-testid="ai-copilot-drawer"]').count()) === 0,
      'Expected AI Copilot drawer collapsed on cold boot'
    )

    // 3-Step Zero-Demo OnboardingWizard + Inline Account Creation
    const wizard = win.locator('[data-testid="onboarding-wizard"]')
    await wizard.waitFor({ state: 'visible', timeout: timeoutMs })
    await captureVerificationScreenshot('01-onboarding-step1.png')

    await win.locator('[data-testid="onboarding-create-ledger-btn"]').click()
    await win.locator('[data-testid="onboarding-step-2"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="onboarding-valuation-timezone"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="onboarding-step2-next-btn"]').click()

    await win.locator('[data-testid="onboarding-step-3"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="onboarding-inline-account-form"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="onboarding-inline-account-name"]').fill('E2E Primary Brokerage')
    await win.locator('[data-testid="onboarding-complete-btn"]').click()
    await wizard.waitFor({ state: 'hidden', timeout: timeoutMs })

    // Completing Step 3 with default task ('holding') opens lazy-loaded TransactionModal in OPENING_POSITION mode
    const txDialog = win.locator('#record-trade-form')
    await txDialog.waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="trade-quick-mode-OPENING_POSITION"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="symbol-search-combobox"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.keyboard.press('Escape')
    await txDialog.waitFor({ state: 'hidden', timeout: timeoutMs })

    // Bilingual zh-CN <-> en sidebar toggle round-trip
    const initialLang = await win.evaluate(() => document.documentElement.lang)
    const expectedSwitchedLang = initialLang === 'zh-CN' ? 'en' : 'zh-CN'
    const localeToggleBtn = win.locator('[data-testid="sidebar-locale-toggle"]')
    await localeToggleBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    await localeToggleBtn.click()
    await win.waitForFunction(
      (expected) => document.documentElement.lang === expected,
      expectedSwitchedLang,
      { timeout: timeoutMs }
    )
    await captureVerificationScreenshot('02-locale-switched.png')
    await localeToggleBtn.click()
    await win.waitForFunction(
      (expected) => document.documentElement.lang === expected,
      initialLang,
      { timeout: timeoutMs }
    )

    assertZeroRuntimeErrors('Journey 1 (Zero-Demo Cold Boot, 3-Step Onboarding & Bilingual Toggle)')
    journeysPassed += 1
    log('Journey 1 passed.')

    // -----------------------------------------------------------------------
    // Journey 2 — Privacy Canary 8362517 (Views + MaskedNumberInput) & Pro Mode Toggle
    // -----------------------------------------------------------------------
    log('Journey 2: seeding canary 8362517 real trade, verifying views + MaskedNumberInput privacy blur & Pro Mode...')
    const CANARY_DIGITS = '8362517'
    const CANARY_FORMATTED = '8,362,517'

    // Seed a real deposit + BUY with canary amount 83625.17 CNY (8_362_517 minor) through live preload IPC
    const seedResult = await win.evaluate(async () => {
      const api = window.folioApi
      if (!api) return { ok: false, error: 'missing folioApi' }
      const accountsRes = await api.listAccounts()
      if (!accountsRes.ok || !accountsRes.data.length) {
        return { ok: false, error: 'no account found after onboarding' }
      }
      const acc = accountsRes.data[0]
      const groupsRes = await api.listGroups()
      const grp = groupsRes.ok ? groupsRes.data.find((g) => g.scope === 'investment') ?? groupsRes.data[0] : null
      if (!grp) return { ok: false, error: 'no group' }

      const depRes = await api.recordTrade({
        eventType: 'DEPOSIT',
        eventDate: '2026-12-10',
        accountId: acc.id,
        linkCashAccount: true,
        grossAmountMinor: 8_362_517,
        currency: 'CNY',
        note: 'Canary seed deposit'
      })
      if (!depRes.ok) return { ok: false, error: 'deposit failed: ' + depRes.message }

      const assetRes = await api.upsertAsset({
        symbol: '600519.SH',
        market: 'CN_A',
        assetClass: 'equity_cn',
        name: '贵州茅台',
        currency: 'CNY',
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        includeInInvestment: true,
        accountId: acc.id,
        groupId: grp.id
      })
      if (!assetRes.ok) return { ok: false, error: 'asset failed: ' + assetRes.message }

      const buyRes = await api.recordTrade({
        eventType: 'BUY',
        eventDate: '2026-12-11',
        accountId: acc.id,
        assetId: assetRes.data.id,
        cashAccountId: acc.id,
        linkCashAccount: true,
        quantityScaled: 100_000_000,
        unitPriceScaled: 836_251_700,
        grossAmountMinor: 8_362_517,
        feeMinor: 0,
        currency: 'CNY',
        note: 'Canary 8362517 buy'
      })
      return { ok: buyRes.ok, error: buyRes.ok ? null : buyRes.message }
    })
    assertCondition(
      Boolean(seedResult.ok),
      `Failed to seed canary real trade via folioApi: ${String(seedResult.error)}`
    )

    // Reload workbench by switching tabs back to Overview so seeded canary data renders cleanly
    await waitForMainReady(win, 'holdings', timeoutMs)
    await waitForMainReady(win, 'overview', timeoutMs)
    await win.waitForFunction(
      (reSource) => {
        const main = document.querySelector('main')
        return Boolean(main && new RegExp(reSource).test(main.innerText || ''))
      },
      UNMASKED_CURRENCY_RE.source,
      { timeout: timeoutMs }
    )
    await captureVerificationScreenshot('03-overview-unmasked.png')

    // Enable Privacy Blur via TitleBar button
    const privacyBtn = win.locator('[data-testid="titlebar-privacy-btn"]')
    await privacyBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    await privacyBtn.click()
    await win.locator('[data-testid="titlebar-privacy-active-pill"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // Verify ZERO canary 8362517 or unmasked currency across ALL everyday + Round 6 Market & Tools views while masked!
    for (const navId of ['overview', 'holdings', 'journal', 'returns', 'plan', 'market', 'tools']) {
      await waitForMainReady(win, navId, timeoutMs)
      const mainText = await win.locator('main').innerText()
      const digitsOnly = mainText.replace(/[,\.\s]/g, '')
      assertCondition(
        !digitsOnly.includes(CANARY_DIGITS) && !mainText.includes(CANARY_FORMATTED),
        `Privacy canary 8362517 leaked on view '${navId}' while masked!`
      )
      assertCondition(
        !UNMASKED_CURRENCY_RE.test(mainText),
        `Unmasked currency leaked on view '${navId}' while masked: ${mainText.match(UNMASKED_CURRENCY_RE)?.[0]}`
      )
    }
    await captureVerificationScreenshot('04-privacy-masked.png')

    // Verify MaskedNumberInput inside TransactionModal also masks 8362517 & B09 dirty-form guard triggers cleanly!
    await win.locator('[data-testid="titlebar-record-btn"]').click()
    await win.locator('#record-trade-form').waitFor({ state: 'visible', timeout: timeoutMs })
    const maskedInputs = win.locator('#record-trade-form input[type="password"]')
    await maskedInputs.first().waitFor({ state: 'visible', timeout: timeoutMs })
    await maskedInputs.first().fill(CANARY_DIGITS)
    const modalVisibleText = await win.locator('#record-trade-form').innerText()
    assertCondition(
      !modalVisibleText.replace(/[,\.\s]/g, '').includes(CANARY_DIGITS),
      'Privacy canary 8362517 leaked inside TransactionModal while privacy blur is active!'
    )
    await win.keyboard.press('Escape')
    await win.locator('[data-testid="trade-dirty-confirm-banner"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="trade-discard-close-btn"]').click()
    await win.locator('#record-trade-form').waitFor({ state: 'hidden', timeout: timeoutMs })

    // Disable Privacy Blur -> currency reveals cleanly
    await privacyBtn.click()
    await win.locator('[data-testid="titlebar-privacy-active-pill"]').waitFor({
      state: 'hidden',
      timeout: timeoutMs
    })
    await waitForMainReady(win, 'overview', timeoutMs)

    // Software updates must be accessible without enabling advanced mode or downloading a file.
    await waitForMainReady(win, 'settings', timeoutMs)
    await win.getByTestId('settings-updates-shortcut').click()
    await win.getByTestId('updater-check-btn').waitFor({ state: 'visible', timeout: timeoutMs })
    if (process.env.GILDSTEP_E2E_CHECK_RELEASE === '1') {
      await win.getByTestId('updater-check-btn').click()
      await win.getByTestId('updater-check-btn').evaluate((button) => {
        if (!button.disabled) return
        return new Promise((resolve) => {
          const observer = new MutationObserver(() => {
            if (!button.disabled) { observer.disconnect(); resolve() }
          })
          observer.observe(button, { attributes: true, attributeFilter: ['disabled'] })
          setTimeout(() => { observer.disconnect(); resolve() }, 12000)
        })
      })
      log('Release check: ' + (await win.getByTestId('settings-app-updater-section').innerText()).slice(0, 420))
    }
    await captureVerificationScreenshot('updates.png')

    // Pro Mode master toggle ON/OFF + 5 Curated Themes + Density Toggle in Settings -> Appearance
    await waitForMainReady(win, 'settings', timeoutMs)
    await win.locator('[data-testid="settings-nav-appearance"]').click()
    await win.locator('[data-testid="theme-palette-card-ivory-daylight"]').click()
    await win.waitForFunction(() => document.documentElement.dataset.themePalette === 'ivory-daylight', undefined, { timeout: timeoutMs })
    await win.locator('[data-testid="theme-palette-card-pine-champagne"]').click()
    await win.waitForFunction(() => document.documentElement.dataset.themePalette === 'pine-champagne', undefined, { timeout: timeoutMs })
    await win.locator('[data-testid="density-mode-compact"]').click()
    await win.waitForFunction(() => document.documentElement.dataset.density === 'compact', undefined, { timeout: timeoutMs })
    await win.locator('[data-testid="density-mode-comfortable"]').click()
    await win.waitForFunction(() => document.documentElement.dataset.density === 'comfortable', undefined, { timeout: timeoutMs })
    const proToggle = win.locator('[data-testid="pro-mode-master-toggle"]')
    await proToggle.scrollIntoViewIfNeeded()
    await proToggle.waitFor({ state: 'visible', timeout: timeoutMs })

    // Default OFF -> no sidebar-pro-nav
    assertCondition(
      (await win.locator('[data-testid="sidebar-pro-nav"]').count()) === 0,
      'Expected sidebar-pro-nav hidden while Pro Mode is OFF'
    )
    await proToggle.click()
    await win.locator('[data-testid="sidebar-pro-nav"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const proNavIds = await win
      .locator('[data-nav-id]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-nav-id')))
    assertCondition(
      proNavIds.length > 8 && proNavIds.includes('rebalance'),
      `Expected Pro Mode sidebar to expose rebalance & advanced items, got: ${JSON.stringify(proNavIds)}`
    )
    await captureVerificationScreenshot('05-pro-mode-enabled.png')

    // Toggle Pro Mode back OFF -> returns to clean 8-item everyday + Market & Tools sidebar
    await proToggle.click()
    await win.locator('[data-testid="sidebar-pro-nav"]').waitFor({ state: 'hidden', timeout: timeoutMs })
    const restoredNavIds = await win
      .locator('[data-nav-id]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-nav-id')))
    assertCondition(
      JSON.stringify(restoredNavIds) ===
        JSON.stringify([
          'overview',
          'holdings',
          'journal',
          'returns',
          'plan',
          'market',
          'tools',
          'settings'
        ]),
      `Expected default 8 sidebar nav IDs after toggling Pro Mode OFF, got: ${JSON.stringify(restoredNavIds)}`
    )

    assertZeroRuntimeErrors('Journey 2 (Privacy Canary 8362517 & Pro Mode Toggle)')
    journeysPassed += 1
    log('Journey 2 passed.')

    // -----------------------------------------------------------------------
    // Journey 3 — Everyday Views (Returns Attribution, Plan & Ctrl+K Pinyin Search)
    // -----------------------------------------------------------------------
    log('Journey 3: verifying Returns Attribution, Plan & offline Ctrl+K search...')
    await waitForMainReady(win, 'returns', timeoutMs)
    await win.locator('[data-testid="returns-view"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="returns-tab-calendar"]').click()
    await win.locator('[data-testid="returns-tab-heatmap"]').click()
    await win.locator('[data-testid="portfolio-heatmap-panel"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="returns-tab-market-calendar"]').click()
    await win.locator('[data-testid="market-calendar-related-panel"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="returns-tab-waterfall"]').click()

    await waitForMainReady(win, 'plan', timeoutMs)
    await win.locator('[data-testid="plan-view"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="plan-tab-dca-backtest"]').click()
    await win.locator('[data-testid="dca-backtest-panel"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="plan-tab-obligations"]').click()
    await win.locator('[data-testid="plan-tab-goals"]').click()

    // Ctrl+K Chinese/Pinyin command palette search finds seeded 600519.SH ('gzmt')
    await focusWindowAndBlurEditable(electronApp, win)
    await win.keyboard.press('Control+k')
    const cmdDialog = win.locator('[role="dialog"]').first()
    await cmdDialog.waitFor({ state: 'visible', timeout: timeoutMs })
    const cmdInput = cmdDialog.locator('input[type="text"]').first()
    await cmdInput.waitFor({ state: 'visible', timeout: timeoutMs })
    await cmdInput.fill('gzmt')
    await cmdDialog.locator('button', { hasText: '600519.SH' }).first().waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.keyboard.press('Escape')
    await cmdDialog.waitFor({ state: 'hidden', timeout: timeoutMs })

    // Addendum #3 (#150): verify responsive shell at narrow 960x640 viewport -> zero right-edge clipping
    await electronApp.evaluate(({ BrowserWindow }) => {
      const bw = BrowserWindow.getAllWindows()[0]
      if (bw && !bw.isDestroyed()) {
        bw.setBounds({ x: 40, y: 40, width: 960, height: 640 })
      }
    })
    await waitForMainReady(win, 'overview', timeoutMs)
    if (verbose) {
      log('Narrow window bounds: ' + JSON.stringify(await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map(bw => ({ id: bw.id, visible: bw.isVisible(), bounds: bw.getBounds(), zoom: bw.webContents.getZoomFactor() })))))
      log('Narrow viewport: ' + JSON.stringify(await win.evaluate(() => [window.innerWidth, document.documentElement.scrollWidth])))
      await captureVerificationScreenshot('narrow.png')
    }
    await win.waitForFunction(
      () => window.innerWidth <= 980 && document.documentElement.scrollWidth <= window.innerWidth + 2,
      undefined,
      { timeout: timeoutMs }
    )
    const narrowClipCheck = await win.evaluate(() => {
      const privacy = document.querySelector('[data-testid="titlebar-privacy-btn"]')?.getBoundingClientRect()
      const record = document.querySelector('[data-testid="titlebar-record-btn"]')?.getBoundingClientRect()
      return {
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        privacyRight: privacy ? Math.round(privacy.right) : 0,
        recordRight: record ? Math.round(record.right) : 0
      }
    })
    assertCondition(
      narrowClipCheck.docScrollWidth <= narrowClipCheck.innerWidth + 2 &&
        narrowClipCheck.privacyRight <= narrowClipCheck.innerWidth + 2 &&
        narrowClipCheck.recordRight <= narrowClipCheck.innerWidth + 2,
      `Right-edge clipping detected at 960x640: ${JSON.stringify(narrowClipCheck)}`
    )
    await electronApp.evaluate(({ BrowserWindow }) => {
      const bw = BrowserWindow.getAllWindows()[0]
      if (bw && !bw.isDestroyed()) {
        bw.setBounds({ x: 40, y: 40, width: 1280, height: 820 })
      }
    })

    assertZeroRuntimeErrors('Journey 3 (Returns, Plan & Ctrl+K Pinyin Search)')
    journeysPassed += 1
    log('Journey 3 passed.')

    // -----------------------------------------------------------------------
    // Journey 4 — Settings Sync Center, Real QR/SAS Pairing Modal & SQLite Maintenance
    // -----------------------------------------------------------------------
    log('Journey 4: verifying Sync Center, real QR/SAS Pairing Modal & SQLite maintenance...')
    await waitForMainReady(win, 'settings', timeoutMs)
    await win.locator('[data-testid="settings-nav-sync"]').click()
    await win.locator('[data-testid="sync-center-section"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="sync-card-tailscale"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="sync-card-google-drive"]').waitFor({ state: 'visible', timeout: timeoutMs })

    // More sync options (LAN/WebDAV/Folder) collapsed by default, expand on toggle
    assertCondition(
      (await win.locator('[data-testid="sync-more-options-body"]').count()) === 0,
      'Expected sync-more-options-body collapsed by default'
    )
    await win.locator('[data-testid="sync-more-options-toggle"]').click()
    await win.locator('[data-testid="sync-more-options-body"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await captureVerificationScreenshot('06-sync-center.png')

    // Open Tailscale Pairing Modal -> verify real scannable QR SVG, gildstep://pair/v1?p= URI, Copy Link, and live waiting SAS (no fake '482 917')
    await win.locator('[data-testid="sync-tailscale-pair-btn"]').click()
    const pairModal = win.locator('[data-testid="tailscale-pairing-modal"]')
    await pairModal.waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="tailscale-qr-svg"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="tailscale-copy-uri-btn"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const pairingUriAttr = await win
      .locator('[data-testid="tailscale-qr-payload-box"]')
      .getAttribute('data-pairing-uri')
    assertCondition(
      Boolean(pairingUriAttr && pairingUriAttr.startsWith('gildstep://pair/v1?p=')),
      `Expected zero-secret gildstep://pair/v1?p= URI, got: ${String(pairingUriAttr)}`
    )
    const sasState = await win.locator('[data-testid="tailscale-sas-code"]').getAttribute('data-sas-state')
    const sasText = await win.locator('[data-testid="tailscale-sas-code"]').innerText()
    assertCondition(
      sasState === 'waiting' && !sasText.includes('482 917'),
      `Expected live waiting SAS state (no hardcoded 482 917), got state=${sasState} text=${sasText}`
    )
    await captureVerificationScreenshot('07-tailscale-pairing-qr.png')
    await win.keyboard.press('Escape')
    await pairModal.waitFor({ state: 'hidden', timeout: timeoutMs })

    // Settings -> Data: SQLite maintenance runs cleanly
    await win.locator('[data-testid="settings-nav-data"]').click()
    const sqliteMaintRunBtn = win.locator('[data-testid="sqlite-maintenance-run-btn"]')
    await sqliteMaintRunBtn.scrollIntoViewIfNeeded()
    await sqliteMaintRunBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    await sqliteMaintRunBtn.click()
    await win.waitForFunction(
      () => {
        const card = document.querySelector('[data-testid="sqlite-maintenance-card"]')
        if (!card || !(card instanceof HTMLElement)) return false
        const text = card.innerText || ''
        return /\bok\b/i.test(text) && (text.includes('WAL') || text.includes('预写日志'))
      },
      undefined,
      { timeout: timeoutMs }
    )

    assertZeroRuntimeErrors('Journey 4 (Settings Sync Center, QR Pairing & SQLite Maintenance)')
    journeysPassed += 1
    log('Journey 4 passed.')

    // -----------------------------------------------------------------------
    // Journey 5 — PIN Setup -> Lock -> Unlock Round-Trip
    // -----------------------------------------------------------------------
    log('Journey 5: verifying PIN Setup -> Lock -> Unlock round-trip...')
    await win.locator('[data-testid="settings-nav-security"]').click()
    const securitySection = win.locator('[data-testid="settings-security-section"]')
    await securitySection.scrollIntoViewIfNeeded()
    await securitySection.waitFor({ state: 'visible', timeout: timeoutMs })

    await win.locator('[data-testid="pin-setup-open-btn"]').click()
    await win.locator('[data-testid="pin-new-input"]').fill(TEST_PIN)
    await win.locator('[data-testid="pin-confirm-input"]').fill(TEST_PIN)
    await win.locator('[data-testid="pin-submit-btn"]').click()

    const lockNowBtn = win.locator('[data-testid="pin-lock-now-btn"]')
    await lockNowBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="titlebar-lock-btn"]').waitFor({ state: 'visible', timeout: timeoutMs })

    // Trigger Lock
    await lockNowBtn.click()
    await win.locator('[data-testid="lock-screen"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const pinInput = win.locator('#vault-pin-input')
    await pinInput.waitFor({ state: 'visible', timeout: timeoutMs })
    await captureVerificationScreenshot('08-lock-screen.png')

    // Assert sensitive portfolio UI is completely unmounted/hidden while locked & ZERO canary/currency leaks
    assertCondition(
      (await win.locator('[data-nav-id]').count()) === 0,
      'Sidebar navigation remained mounted while LockScreen is active'
    )
    assertCondition(
      (await win.locator('[data-testid="settings-security-section"]').count()) === 0,
      'Settings view remained mounted while LockScreen is active'
    )
    const lockedBodyText = await win.locator('body').innerText()
    assertCondition(
      !lockedBodyText.replace(/[,\.\s]/g, '').includes(CANARY_DIGITS),
      'Privacy canary 8362517 leaked on LockScreen!'
    )
    assertCondition(
      !UNMASKED_CURRENCY_RE.test(lockedBodyText),
      `Unmasked currency leaked on LockScreen: ${lockedBodyText.match(UNMASKED_CURRENCY_RE)?.[0]}`
    )

    // Unlock with PIN
    await pinInput.fill(TEST_PIN)
    await win.locator('[data-testid="lock-pin-submit-btn"]').click()

    // Assert LockScreen disappears and main workbench restores cleanly
    await win.locator('[data-testid="lock-screen"]').waitFor({ state: 'hidden', timeout: timeoutMs })
    await win.locator('[data-nav-id="overview"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="titlebar-lock-btn"]').waitFor({ state: 'visible', timeout: timeoutMs })

    await waitForMainReady(win, 'overview', timeoutMs)
    await win.waitForFunction(
      (reSource) => {
        const main = document.querySelector('main')
        return Boolean(main && new RegExp(reSource).test(main.innerText || ''))
      },
      UNMASKED_CURRENCY_RE.source,
      { timeout: timeoutMs }
    )

    assertZeroRuntimeErrors('Journey 5 (PIN Setup -> Lock -> Unlock)')
    journeysPassed += 1
    log('Journey 5 passed.')

    // -----------------------------------------------------------------------
    // Journey 6 — v1.4.0 Deep Analytics, Strategy Tags, Cloud/S3 Overwrite Sync,
    //             Direct API Key / Patrol & Isolated Demo Sandbox (zh-CN + en + Canary 8362517)
    // -----------------------------------------------------------------------
    log('Journey 6: verifying v1.4.0 Analytics, Strategy Tags, Sync Overwrite, AI Steward & Demo Sandbox...')
    // 6A. Deep Investment Analytics + Privacy Canary 8362517 zero-leak
    await waitForMainReady(win, 'returns', timeoutMs)
    await win.locator('[data-testid="returns-tab-deep-analytics"]').click()
    await win.locator('[data-testid="v14-deep-analytics-panel"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="v14-twrr-benchmark-card"]').waitFor({ state: 'visible', timeout: timeoutMs })

    await win.locator('[data-testid="v14-analytics-subtab-attribution"]').click()
    await win.locator('[data-testid="v14-three-factor-attribution-card"]').waitFor({ state: 'visible', timeout: timeoutMs })

    // Enable Privacy Mode and verify Canary 8362517 never leaks in 3-Factor Attribution, Dividend, or Stress Sandbox
    await win.locator('[data-testid="titlebar-privacy-btn"]').click()
    await win.locator('[data-testid="titlebar-privacy-active-pill"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const attrMaskedText = await win.locator('[data-testid="v14-three-factor-attribution-card"]').innerText()
    assertCondition(
      !attrMaskedText.replace(/[,\.\s]/g, '').includes(CANARY_DIGITS) && !UNMASKED_CURRENCY_RE.test(attrMaskedText),
      `Privacy leak in v1.4 3-Factor Attribution: ${attrMaskedText.slice(0, 200)}`
    )

    await win.locator('[data-testid="v14-analytics-subtab-dividend"]').click()
    await win.locator('[data-testid="v14-dividend-calendar-card"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const divMaskedText = await win.locator('[data-testid="v14-dividend-calendar-card"]').innerText()
    assertCondition(
      !divMaskedText.replace(/[,\.\s]/g, '').includes(CANARY_DIGITS) && !UNMASKED_CURRENCY_RE.test(divMaskedText),
      `Privacy leak in v1.4 Dividend Calendar: ${divMaskedText.slice(0, 200)}`
    )

    await win.locator('[data-testid="v14-analytics-subtab-sandbox"]').click()
    await win.locator('[data-testid="v14-whatif-stress-card"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="v14-lumpsum-dca-card"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const sandboxMaskedText = await win.locator('[data-testid="v14-deep-analytics-panel"]').innerText()
    assertCondition(
      !sandboxMaskedText.replace(/[,\.\s]/g, '').includes(CANARY_DIGITS) && !UNMASKED_CURRENCY_RE.test(sandboxMaskedText),
      `Privacy leak in v1.4 Stress/DCA Sandbox: ${sandboxMaskedText.slice(0, 200)}`
    )
    // Restore Privacy Mode OFF
    await win.locator('[data-testid="titlebar-privacy-btn"]').click()
    await win.locator('[data-testid="titlebar-privacy-active-pill"]').waitFor({ state: 'hidden', timeout: timeoutMs })

    // 6B. Strategy Tags & Goal Buckets on Holdings
    await waitForMainReady(win, 'holdings', timeoutMs)
    await win.locator('[data-testid="holdings-tab-strategy-tags"]').click()
    await win.locator('[data-testid="v14-strategy-tags-panel"]').waitFor({ state: 'visible', timeout: timeoutMs })

    // 6C. Settings Sync Overwrite Policy, Broker API Partition, Cloud Drive & S3 + AI Direct Key / Weekly Patrol
    await waitForMainReady(win, 'settings', timeoutMs)
    await win.locator('[data-testid="settings-nav-sync"]').click()
    await win.locator('[data-testid="v14-cloud-sync-overwrite-panel"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="sync-overwrite-policy-banner"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="sync-broker-api-isolated-list"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="v14-s3-sync-config-card"]').waitFor({ state: 'visible', timeout: timeoutMs })

    await win.locator('[data-testid="settings-nav-agent"]').click()
    await win.locator('[data-testid="v14-direct-apikey-card"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="v14-ai-data-sharing-card"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="v14-weekly-patrol-card"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="v14-run-patrol-now-btn"]').click()
    await win.locator('[data-testid="v14-weekly-brief-reader"]').waitFor({ state: 'visible', timeout: timeoutMs })

    // 6D. Isolated Demo Sandbox Mode enter -> persistent banner -> verify BOTH zh-CN & en -> clean exit
    await win.locator('[data-testid="settings-nav-ledger"]').click()
    await win.locator('[data-testid="settings-demo-enter-btn"]').click()
    await win.locator('[data-testid="demo-sandbox-banner"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const langBeforeDemo = await win.evaluate(() => document.documentElement.lang)

    // Ensure zh-CN first so both zh-CN and en assertions are deterministic regardless of host OS locale
    if (langBeforeDemo !== 'zh-CN') {
      await win.locator('[data-testid="sidebar-locale-toggle"]').click()
      await win.waitForFunction(
        () => document.documentElement.lang === 'zh-CN',
        undefined,
        { timeout: timeoutMs }
      )
    }
    const zhDemoBannerText = await win.locator('[data-testid="demo-sandbox-banner"]').innerText()
    assertCondition(
      !zhDemoBannerText.includes('{{'),
      `Unresolved i18n slot in Demo banner (zh-CN): ${zhDemoBannerText}`
    )

    // Switch locale to English via the real sidebar toggle and verify pure English on Demo banner & Deep Analytics
    await win.locator('[data-testid="sidebar-locale-toggle"]').click()
    await win.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="demo-sandbox-banner"]')
        return (
          document.documentElement.lang === 'en' &&
          Boolean(el && /Demo Sandbox/i.test(el.textContent || ''))
        )
      },
      undefined,
      { timeout: timeoutMs }
    )
    const enDemoBannerText = await win.locator('[data-testid="demo-sandbox-banner"]').innerText()
    assertCondition(
      !/\p{Script=Han}/u.test(enDemoBannerText) && !enDemoBannerText.includes('{{'),
      `Han or unresolved slot leaked in English Demo banner: ${enDemoBannerText}`
    )

    // Verify Deep Analytics renders cleanly in English on seeded Demo Sandbox data
    await waitForMainReady(win, 'returns', timeoutMs)
    await win.locator('[data-testid="returns-tab-deep-analytics"]').click()
    await win.locator('[data-testid="v14-deep-analytics-panel"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const enDeepAnalyticsText = await win.locator('[data-testid="v14-deep-analytics-panel"]').innerText()
    assertCondition(
      !/\p{Script=Han}/u.test(enDeepAnalyticsText) && !enDeepAnalyticsText.includes('{{'),
      `Han or unresolved slot leaked in English Deep Analytics: ${enDeepAnalyticsText.slice(0, 200)}`
    )

    // Exit Demo Sandbox cleanly and restore initial locale via sidebar toggle
    await win.locator('[data-testid="demo-banner-exit-btn"]').click()
    await win.locator('[data-testid="demo-sandbox-banner"]').waitFor({ state: 'hidden', timeout: timeoutMs })
    if (langBeforeDemo !== 'en') {
      await win.locator('[data-testid="sidebar-locale-toggle"]').click()
      await win.waitForFunction(
        (expected) => document.documentElement.lang === expected,
        langBeforeDemo,
        { timeout: timeoutMs }
      )
    }

    assertZeroRuntimeErrors('Journey 6 (v1.4.0 Analytics, Strategy Tags, Overwrite Sync, AI & Demo Sandbox)')
    journeysPassed += 1
    log('Journey 6 passed.')

    // Restore host clipboard if we modified it
    if (didModifyClipboard && savedHostClipboardText !== null) {
      await electronApp.evaluate(({ clipboard }, prev) => {
        clipboard.writeText(prev)
      }, savedHostClipboardText)
      didModifyClipboard = false
    }

    // -----------------------------------------------------------------------
    // Clean Teardown
    // -----------------------------------------------------------------------
    log('Closing Electron app cleanly...')
    await electronApp.close()
    electronApp = null

    const exitRes = await Promise.race([
      exitPromise.then((res) => ({ exited: true, ...res })),
      waitForProcessExit(childProcess, 10_000)
    ])
    if (!exitRes.exited) {
      killProcessTreeSync(childProcess?.pid)
      throw new Error('Electron process did not exit cleanly within 10000ms after close()')
    }
    assertCondition(
      exitRes.code === 0,
      `Expected Electron exit code 0, got code=${String(exitRes.code)} signal=${String(exitRes.signal)}`
    )

    const cleanup = await removeTempDirWithRetry(tempRootDir)
    assertCondition(
      cleanup.removed,
      `Failed to remove isolated temp directory: ${tempRootDir}${cleanup.error ? ` (${cleanup.error})` : ''}`
    )

    const durationMs = Math.max(0, Date.now() - startedAt)
    console.log(
      `OK: Electron E2E passed (mode=${MODE}, journeys=${journeysPassed}/${TOTAL_JOURNEYS}, pageErrors=${pageErrors.length}, durationMs=${durationMs})`
    )
    process.exit(0)
  } finally {
    if (electronApp) {
      try {
        if (didModifyClipboard && savedHostClipboardText !== null) {
          await electronApp.evaluate(({ clipboard }, prev) => {
            clipboard.writeText(prev)
          }, savedHostClipboardText)
        }
      } catch {
        // ignore clipboard restore error during failure cleanup
      }
      try {
        await electronApp.close()
      } catch {
        // fall through to kill
      }
    }
    if (childProcess && childProcess.exitCode === null && childProcess.signalCode === null) {
      const waitRes = await waitForProcessExit(childProcess, 3_000)
      if (!waitRes.exited) {
        killProcessTreeSync(childProcess.pid)
      }
    }
    await removeTempDirWithRetry(tempRootDir)
  }
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isDirectExecution) {
  main().catch((err) => {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`FAIL: Electron E2E failed (mode=${MODE}) — ${message}`)
    process.exit(1)
  })
}
