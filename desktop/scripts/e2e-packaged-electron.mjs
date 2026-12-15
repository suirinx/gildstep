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
const TOTAL_JOURNEYS = 5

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
      await win.setViewportSize({ width: 1440, height: 900 })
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

    const navCount = await win.locator('[data-nav-id]').count()
    assertCondition(navCount === 6, `Expected 6 default sidebar navigation items, got ${navCount}`)
    const defaultNavIds = await win
      .locator('[data-nav-id]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-nav-id')))
    assertCondition(
      JSON.stringify(defaultNavIds) ===
        JSON.stringify(['overview', 'holdings', 'rebalance', 'obligations', 'intel', 'settings']),
      `Unexpected default sidebar nav IDs: ${JSON.stringify(defaultNavIds)}`
    )

    // v1.8.0 N1 defaults: dark theme & brass accent preset
    const initialTokens = await win.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      accentPreset: document.documentElement.dataset.accentPreset
    }))
    assertCondition(
      initialTokens.theme === 'dark',
      `Expected default theme 'dark', got '${String(initialTokens.theme)}'`
    )
    assertCondition(
      initialTokens.accentPreset === 'brass',
      `Expected default accentPreset 'brass', got '${String(initialTokens.accentPreset)}'`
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
    const aiDrawerToggleBtn = win.locator('[data-testid="titlebar-ai-drawer-btn"]')
    await aiDrawerToggleBtn.waitFor({ state: 'visible', timeout: timeoutMs })

    // v1.8.1 1-Click Sidebar Locale Toggle round-trip (en <-> zh-CN) + v1.9.5 Offline Pinyin Ctrl+K Search
    const verifyOfflinePinyinCtrlK = async () => {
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
    }

    const initialLang = await win.evaluate(() => document.documentElement.lang)
    const expectedSwitchedLang = initialLang === 'zh-CN' ? 'en' : 'zh-CN'
    if (initialLang === 'zh-CN') {
      await verifyOfflinePinyinCtrlK()
    }
    const localeToggleBtn = win.locator('[data-testid="sidebar-locale-toggle"]')
    await localeToggleBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    await localeToggleBtn.click()
    await win.waitForFunction(
      (expected) => document.documentElement.lang === expected,
      expectedSwitchedLang,
      { timeout: timeoutMs }
    )
    if (expectedSwitchedLang === 'zh-CN') {
      await verifyOfflinePinyinCtrlK()
    }
    await localeToggleBtn.click()
    await win.waitForFunction(
      (expected) => document.documentElement.lang === expected,
      initialLang,
      { timeout: timeoutMs }
    )

    const overviewCurrent = await win.locator('[data-nav-id="overview"]').getAttribute('aria-current')
    assertCondition(overviewCurrent === 'page', `Expected overview nav active on cold boot, got ${overviewCurrent}`)

    // Cold boot in brand-new temp userData should open seeded Demo profile cleanly
    await win.locator('[data-testid="demo-profile-banner"]').waitFor({ state: 'visible', timeout: timeoutMs })
    assertCondition(
      (await win.locator('[data-testid="lock-screen"]').count()) === 0,
      'Unexpected LockScreen on fresh cold boot'
    )

    // Verify seeded Overview KPI values rendered (wait briefly for initial overview IPC data)
    await win.waitForFunction(
      (reSource) => {
        const main = document.querySelector('main')
        return Boolean(main && new RegExp(reSource).test(main.innerText || ''))
      },
      UNMASKED_CURRENCY_RE.source,
      { timeout: timeoutMs }
    )

    // v1.9.3 Overview Demo Welcome Strip + Simple-mode zero-jargon verification
    await win.locator('[data-testid="overview-demo-welcome-strip"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="overview-start-personal-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    const overviewSimpleText = await win.locator('main').innerText()
    assertCondition(
      !/Forward-Only|BOD TWR/i.test(overviewSimpleText),
      `Expected zero Forward-Only / BOD TWR jargon in Simple mode Overview, got: ${overviewSimpleText.slice(0, 300)}`
    )

    // v1.9.4 Overview Simple mode % Y-axis & Monthly/Yearly Return Calendar switcher
    await win.locator('[data-y-axis-mode="pct"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="overview-stage-calendar-tab"]').click()
    await win.locator('[data-testid="return-calendar-panel"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="return-calendar-grid"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="return-calendar-mode-year"]').click()
    await win.locator('[data-testid="return-calendar-year-grid"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="overview-stage-curve-tab"]').click()
    await win.locator('[data-y-axis-mode="pct"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // v1.9.5 Overview < Prev / Next > period stepping (1W window over 30 Demo snapshots)
    await win.locator('[data-testid="overview-range-1W"]').click()
    const periodRangeLabel = win.locator('[data-testid="overview-period-range-label"]')
    await periodRangeLabel.waitFor({ state: 'visible', timeout: timeoutMs })
    const initialPeriodRangeText = (await periodRangeLabel.innerText()).trim()
    const periodPrevBtn = win.locator('[data-testid="overview-period-prev-btn"]')
    const periodNextBtn = win.locator('[data-testid="overview-period-next-btn"]')
    await periodPrevBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    assertCondition(
      !(await periodPrevBtn.isDisabled()),
      'Expected overview-period-prev-btn to be enabled on 1W timeframe over Demo snapshots'
    )
    await periodPrevBtn.click()
    await win.waitForFunction(
      (prevText) => {
        const el = document.querySelector('[data-testid="overview-period-range-label"]')
        return Boolean(el && el.textContent && el.textContent.trim() !== prevText)
      },
      initialPeriodRangeText,
      { timeout: timeoutMs }
    )
    assertCondition(
      !(await periodNextBtn.isDisabled()),
      'Expected overview-period-next-btn to be enabled after stepping to previous period'
    )
    await periodNextBtn.click()
    await win.waitForFunction(
      (expectedText) => {
        const el = document.querySelector('[data-testid="overview-period-range-label"]')
        return Boolean(el && el.textContent && el.textContent.trim() === expectedText)
      },
      initialPeriodRangeText,
      { timeout: timeoutMs }
    )
    await win.locator('[data-testid="overview-range-1M"]').click()

    // v1.9.5 Unified Health Center Modal (via Overview pill + StatusBar trigger)
    const overviewHealthBtn = win.locator('[data-testid="overview-health-center-btn"]')
    await overviewHealthBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    const statusHealthBtn = win.locator('[data-testid="statusbar-health-center-btn"]')
    await statusHealthBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    await overviewHealthBtn.click()
    const healthModal = win.locator('[data-testid="health-center-modal"]')
    await healthModal.waitFor({ state: 'visible', timeout: timeoutMs })
    for (const tabId of ['all', 'prices', 'fx', 'transfers', 'accounts', 'xray', 'dismissed']) {
      await win.locator(`[data-testid="health-center-tab-${tabId}"]`).waitFor({
        state: 'visible',
        timeout: timeoutMs
      })
    }
    await win.waitForFunction(
      () => {
        const btn = document.querySelector('[data-testid="health-center-refresh-btn"]')
        return Boolean(btn && btn instanceof HTMLButtonElement && !btn.disabled)
      },
      undefined,
      { timeout: timeoutMs }
    )
    await captureVerificationScreenshot('v195_verify_health_transfer.png')
    await win.keyboard.press('Escape')
    await healthModal.waitFor({ state: 'hidden', timeout: timeoutMs })

    await statusHealthBtn.click()
    await healthModal.waitFor({ state: 'visible', timeout: timeoutMs })
    await win.keyboard.press('Escape')
    await healthModal.waitFor({ state: 'hidden', timeout: timeoutMs })

    // v1.9.3 / v1.9.4 AI Copilot Drawer: 2-row header, unified Send CTA, OCR paste button, 3 starter cards & instant Enter offline NL bookkeeping parse
    await aiDrawerToggleBtn.click()
    await win.locator('[data-testid="ai-copilot-drawer"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="ai-drawer-thread-bar"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="ai-drawer-context-chip"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="ai-drawer-model-perm-bar"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="ai-drawer-send-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="ai-drawer-paste-image-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    // Demo seeds an initial thread with sample messages; start a new thread to verify the 3 empty-thread starter cards
    await win.locator('[data-testid="ai-drawer-new-thread-btn"]').click()
    for (const starterId of [
      'ai-starter-card-trade',
      'ai-starter-card-holdings',
      'ai-starter-card-screenshot'
    ]) {
      await win.locator(`[data-testid="${starterId}"]`).waitFor({
        state: 'visible',
        timeout: timeoutMs
      })
    }
    const aiPromptInput = win.locator('[data-testid="ai-drawer-prompt-input"]')
    await aiPromptInput.waitFor({ state: 'visible', timeout: timeoutMs })
    await aiPromptInput.fill('昨天在招行买入 100 股腾讯 410 港币；招行卡转入 50000 元')
    await aiPromptInput.press('Enter')
    await win.locator('[data-testid="ai-copilot-drawer"] [data-testid="ai-nl-action-cards"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    const nlCardCount = await win
      .locator('[data-testid="ai-copilot-drawer"] [data-testid^="nl-action-card-"]')
      .count()
    assertCondition(
      nlCardCount >= 2,
      `Expected at least 2 parsed NL action cards inside AI Copilot Drawer on Enter, got ${nlCardCount}`
    )
    await aiDrawerToggleBtn.click()
    await win.locator('[data-testid="ai-copilot-drawer"]').waitFor({
      state: 'hidden',
      timeout: timeoutMs
    })

    assertZeroRuntimeErrors('Journey 1 (Cold Boot & Health)')
    journeysPassed += 1
    log('Journey 1 passed.')

    // -----------------------------------------------------------------------
    // Journey 2 — Profile & Privacy Mask (`P`)
    // -----------------------------------------------------------------------
    log('Journey 2: verifying Privacy Mask (`P`) & Demo <-> Real profile switching...')
    const privacyBtn = win.locator('[data-testid="titlebar-privacy-btn"]')
    await privacyBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    assertCondition(
      (await privacyBtn.getAttribute('data-active')) === 'false',
      'Expected privacy mask disabled initially'
    )

    // Press `P` shortcut to toggle privacy mask ON
    await focusWindowAndBlurEditable(electronApp, win)
    await win.keyboard.press('p')
    await win.locator('[data-testid="titlebar-privacy-btn"][data-active="true"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="titlebar-privacy-active-pill"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    const maskedOverviewText = await win.locator('main').innerText()
    assertCondition(
      maskedOverviewText.includes(DEFAULT_MASK_DOTS),
      `Expected masked indicator (${DEFAULT_MASK_DOTS}) in Overview when privacy mask is ON`
    )
    assertCondition(
      !UNMASKED_CURRENCY_RE.test(maskedOverviewText),
      `Unmasked currency leaked in Overview while privacy mask is ON: ${maskedOverviewText.match(UNMASKED_CURRENCY_RE)?.[0]}`
    )

    // Toggle privacy mask OFF via `P` shortcut and verify unmasked amounts return
    await focusWindowAndBlurEditable(electronApp, win)
    await win.keyboard.press('p')
    await win.locator('[data-testid="titlebar-privacy-btn"][data-active="false"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    assertCondition(
      (await win.locator('[data-testid="titlebar-privacy-active-pill"]').count()) === 0,
      'Expected titlebar-privacy-active-pill hidden after turning privacy mask OFF'
    )

    // v1.9.4 TitleBar privacy button direct click displays active pill, then toggles back off
    await privacyBtn.click()
    await win.locator('[data-testid="titlebar-privacy-active-pill"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await privacyBtn.click()
    await win.locator('[data-testid="titlebar-privacy-active-pill"]').waitFor({
      state: 'hidden',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="titlebar-privacy-btn"][data-active="false"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.waitForFunction(
      (reSource) => {
        const main = document.querySelector('main')
        return Boolean(main && new RegExp(reSource).test(main.innerText || ''))
      },
      UNMASKED_CURRENCY_RE.source,
      { timeout: timeoutMs }
    )

    // Switch Demo -> Real via DemoProfileBanner leave button
    await win.locator('[data-testid="demo-leave-btn"]').click()
    await win.locator('[data-testid="demo-profile-banner"]').waitFor({
      state: 'hidden',
      timeout: timeoutMs
    })

    // Open Settings -> Ledger group to verify active profile is `real`, then switch cleanly back to `demo`
    await waitForMainReady(win, 'settings', timeoutMs)
    await win.locator('[data-testid="settings-nav-ledger"]').click()
    await win.locator('[data-testid="profile-active-badge"][data-profile="real"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="profile-switch-btn"]').click()
    await win.locator('[data-testid="demo-profile-banner"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    // Profile switch increments ledgerGeneration and remounts SettingsView on default Appearance group
    await win.locator('[data-testid="settings-nav-ledger"]').click()
    await win.locator('[data-testid="profile-active-badge"][data-profile="demo"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // Enable Quant Lab module for Journey 3 verification (restored off in Journey 4)
    await win.locator('[data-testid="settings-nav-appearance"]').click()
    const quantLabToggleForJ3 = win.locator('[data-testid="advanced-module-toggle-quantLab"]')
    await quantLabToggleForJ3.scrollIntoViewIfNeeded()
    await quantLabToggleForJ3.waitFor({ state: 'visible', timeout: timeoutMs })
    await quantLabToggleForJ3.click()

    assertZeroRuntimeErrors('Journey 2 (Profile & Privacy Mask)')
    journeysPassed += 1
    log('Journey 2 passed.')

    // -----------------------------------------------------------------------
    // Journey 3 — Lazy-Loaded Views & v1.6.0 Annual Attribution Panel
    // -----------------------------------------------------------------------
    log('Journey 3: navigating lazy views & testing v1.6.0 Annual Attribution Panel...')

    // Holdings (lazy-loaded) + v1.9.3 Simple-mode 5 core tabs + More Tools dropdown + v1.8.0 Insights
    await waitForMainReady(win, 'holdings', timeoutMs)
    await win.waitForFunction(
      () => {
        const main = document.querySelector('main')
        return Boolean(main && main.innerText.trim().length > 60 && !main.querySelector('[role="status"]'))
      },
      undefined,
      { timeout: timeoutMs }
    )
    for (const coreTabId of [
      'holdings-positions-tab',
      'holdings-broker-live-tab',
      'holdings-activities-tab',
      'holdings-insights-tab',
      'holdings-accounts-tab'
    ]) {
      await win.locator(`[data-testid="${coreTabId}"]`).waitFor({
        state: 'visible',
        timeout: timeoutMs
      })
    }
    await win.locator('[data-testid="holdings-more-tabs-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // v1.9.5 Holdings Flat/Grouped toggle + Portfolio Time Machine historical snapshot
    await win.locator('[data-testid="holdings-view-mode-toggle"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="holdings-view-mode-grouped"]').click()
    await win.locator('[data-testid^="holdings-group-header-"]').first().waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    const pastDateObj = new Date(Date.now() - 10 * 86_400_000)
    const pastIsoDate = `${pastDateObj.getUTCFullYear()}-${String(pastDateObj.getUTCMonth() + 1).padStart(2, '0')}-${String(pastDateObj.getUTCDate()).padStart(2, '0')}`
    const tmDateInput = win.locator('[data-testid="holdings-time-machine-date"]')
    await tmDateInput.waitFor({ state: 'visible', timeout: timeoutMs })
    await tmDateInput.fill(pastIsoDate)
    await win.locator('[data-testid="holdings-time-machine-btn"]').click()
    await win.locator('[data-testid="holdings-time-machine-banner"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid^="holdings-time-machine-row-"]').first().waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.evaluate(() => {
      const main = document.querySelector('main')
      if (main) main.scrollTop = 0
    })
    await captureVerificationScreenshot('v195_verify_holdings_grouped_timemachine.png')
    await win.locator('[data-testid="holdings-time-machine-reset-btn"]').click()
    await win.locator('[data-testid="holdings-time-machine-banner"]').waitFor({
      state: 'hidden',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="holdings-view-mode-flat"]').click()
    const insightsTab = win.locator('[data-testid="holdings-insights-tab"]')
    await insightsTab.waitFor({ state: 'visible', timeout: timeoutMs })
    await insightsTab.click()
    await win.locator('[data-testid="holdings-insights-board"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    for (const gaugeId of [
      'insights-gauge-currency',
      'insights-gauge-account',
      'insights-gauge-class'
    ]) {
      await win.locator(`[data-testid="${gaugeId}"]`).waitFor({
        state: 'visible',
        timeout: timeoutMs
      })
      assertCondition(
        (await win.locator(`[data-testid="${gaugeId}"] svg`).count()) >= 1,
        `Expected SVG arc gauge inside [data-testid="${gaugeId}"]`
      )
    }
    await win.locator('[data-testid="holdings-heatmap-treemap"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // v1.9.0 / v1.9.4 Holdings -> Activities Explorer tab + Inline Activity Edit modal
    const activitiesTab = win.locator('[data-testid="holdings-activities-tab"]')
    await activitiesTab.waitFor({ state: 'visible', timeout: timeoutMs })
    await activitiesTab.click()
    await win.locator('[data-testid="activities-explorer-panel"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid^="activity-row-"]').first().waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    const firstEditBtn = win.locator('[data-testid^="activity-edit-btn-"]').first()
    await firstEditBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    await firstEditBtn.click()
    await win.locator('[data-testid="activity-edit-dialog"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="activity-edit-audit-note"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[role="dialog"] > div:last-child button[type="button"]').first().click()
    await win.locator('[data-testid="activity-edit-dialog"]').waitFor({
      state: 'hidden',
      timeout: timeoutMs
    })

    // v1.9.5 Activities Explorer -> Match Transfers (TransferReviewModal)
    const transferReviewBtn = win.locator('[data-testid="activities-transfer-review-btn"]')
    await transferReviewBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    await transferReviewBtn.click()
    const transferReviewModal = win.locator('[data-testid="transfer-review-modal"]')
    await transferReviewModal.waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="transfer-review-rescan-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.keyboard.press('Escape')
    await transferReviewModal.waitFor({ state: 'hidden', timeout: timeoutMs })

    // v1.9.1 Holdings -> Live Brokers Hub (Dual-Broker Visual Analytics + What-If + Plan A 2-Step Trade Approval)
    const brokerLiveTab = win.locator('[data-testid="holdings-broker-live-tab"]')
    await brokerLiveTab.waitFor({ state: 'visible', timeout: timeoutMs })
    await brokerLiveTab.click()
    await win.locator('[data-testid="broker-live-hub-panel"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    for (const sectionId of [
      'broker-live-comparison-chart',
      'broker-live-pnl-chart',
      'broker-live-overlap-table',
      'broker-live-options-panel',
      'broker-live-diff-table',
      'broker-live-orders-panel'
    ]) {
      const sectionEl = win.locator(`[data-testid="${sectionId}"]`)
      await sectionEl.scrollIntoViewIfNeeded()
      await sectionEl.waitFor({ state: 'visible', timeout: timeoutMs })
    }

    // What-If Preview -> Submit Plan A Approval -> Verify Disabled Confirm -> Check Box -> Confirm Demo Simulation
    const whatIfBtn = win.locator('[data-testid="broker-whatif-btn"]')
    await whatIfBtn.scrollIntoViewIfNeeded()
    await whatIfBtn.click()
    const whatIfCard = win.locator('[data-testid="broker-whatif-preview-card"]')
    await whatIfCard.scrollIntoViewIfNeeded()
    await whatIfCard.waitFor({ state: 'visible', timeout: timeoutMs })

    const submitApprovalBtn = win.locator('[data-testid="broker-submit-approval-btn"]')
    await submitApprovalBtn.scrollIntoViewIfNeeded()
    await submitApprovalBtn.click()
    const approvalModal = win.locator('[data-testid="broker-trade-approval-modal"]')
    await approvalModal.waitFor({ state: 'visible', timeout: timeoutMs })

    const approvalConfirmBtn = win.locator('[data-testid="broker-approval-confirm-btn"]')
    const approvalCheckbox = win.locator('[data-testid="broker-approval-checkbox"]')
    await approvalConfirmBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    await approvalCheckbox.waitFor({ state: 'visible', timeout: timeoutMs })
    assertCondition(
      await approvalConfirmBtn.isDisabled(),
      'Expected broker-approval-confirm-btn to be disabled before checking Plan A safety checkbox'
    )
    assertCondition(
      !(await approvalCheckbox.isChecked()),
      'Expected broker-approval-checkbox to start unchecked'
    )

    await approvalCheckbox.check()
    await win.waitForFunction(
      () => {
        const btn = document.querySelector('[data-testid="broker-approval-confirm-btn"]')
        return Boolean(btn && btn instanceof HTMLButtonElement && !btn.disabled)
      },
      undefined,
      { timeout: timeoutMs }
    )
    await approvalConfirmBtn.click()
    await approvalModal.waitFor({ state: 'hidden', timeout: timeoutMs })

    // v1.9.0 Obligations -> Goals, Contribution Limits & SIP Plans tab (Demo seeded data)
    await waitForMainReady(win, 'obligations', timeoutMs)
    const goalsTab = win.locator('[data-testid="obligations-goals-tab"]')
    await goalsTab.waitFor({ state: 'visible', timeout: timeoutMs })
    await goalsTab.click()
    await win.locator('[data-testid="goals-limits-panel"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid^="goal-card-"]').first().waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid^="limit-card-"]').first().waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid^="sip-plan-row-"]').first().waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // Rebalance -> Annual Attribution tab (lazy-loaded view + lazy-loaded panel)
    await waitForMainReady(win, 'rebalance', timeoutMs)
    await win.locator('[data-testid="rebalance-tab-simulator"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    const attrTab = win.locator('[data-testid="rebalance-tab-attribution"]')
    await attrTab.waitFor({ state: 'visible', timeout: timeoutMs })
    await attrTab.click()

    await win.locator('[data-testid="annual-attribution-panel"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="attribution-kpi-strip"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="attribution-waterfall-chart"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="attribution-fx-table"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="attribution-realized-pnl-section"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="attribution-wash-sale-section"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="attribution-tax-disclaimer"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="attribution-rebalance-progress"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // Period selector change (trailing_12m -> all_time)
    const periodSelect = win.locator('[data-testid="attribution-period-select"]')
    await periodSelect.waitFor({ state: 'visible', timeout: timeoutMs })
    await periodSelect.selectOption('trailing_12m')
    assertCondition(
      (await periodSelect.inputValue()) === 'trailing_12m',
      'Period select did not switch to trailing_12m'
    )
    await win.locator('[data-testid="attribution-kpi-strip"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await periodSelect.selectOption('all_time')
    assertCondition(
      (await periodSelect.inputValue()) === 'all_time',
      'Period select did not switch to all_time'
    )
    await win.locator('[data-testid="attribution-kpi-strip"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    assertCondition(
      (await win.locator('[data-testid="annual-attribution-panel"] [role="alert"]').count()) === 0,
      'Unexpected error alert inside AnnualAttributionPanel after period switch'
    )

    // Verify `***` privacy masking inside AnnualAttributionPanel & zero currency leaks
    await focusWindowAndBlurEditable(electronApp, win)
    await win.keyboard.press('p')
    await win.locator('[data-testid="titlebar-privacy-btn"][data-active="true"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    const maskedAttrKpiText = await win.locator('[data-testid="attribution-kpi-strip"]').innerText()
    assertCondition(
      maskedAttrKpiText.includes(ATTRIBUTION_MASK_STARS),
      `Expected ${ATTRIBUTION_MASK_STARS} in AnnualAttributionPanel KPI strip when masked, got: ${maskedAttrKpiText}`
    )
    assertCondition(
      !UNMASKED_CURRENCY_RE.test(maskedAttrKpiText),
      `Unmasked currency leaked in AnnualAttributionPanel KPI strip: ${maskedAttrKpiText}`
    )
    await focusWindowAndBlurEditable(electronApp, win)
    await win.keyboard.press('p')
    await win.locator('[data-testid="titlebar-privacy-btn"][data-active="false"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // Copy Markdown action (save/restore host clipboard text cleanly)
    savedHostClipboardText = await electronApp.evaluate(({ clipboard }) => clipboard.readText())
    didModifyClipboard = true
    await electronApp.evaluate(({ clipboard }) => clipboard.writeText(''))
    await focusWindowAndBlurEditable(electronApp, win)
    await win.locator('[data-testid="attribution-copy-md-btn"]').click()
    let copiedMd = ''
    const clipboardDeadline = Date.now() + Math.min(timeoutMs, 5_000)
    while (Date.now() < clipboardDeadline) {
      copiedMd = await electronApp.evaluate(({ clipboard }) => clipboard.readText())
      if (copiedMd.includes('#') && copiedMd.length > 40) break
      await new Promise((r) => setTimeout(r, 50))
    }
    assertCondition(
      copiedMd.includes('#') && copiedMd.length > 40,
      `Expected Copy Markdown to write attribution markdown report to clipboard (got ${copiedMd.length} chars)`
    )

    // Export CSV action (intercept Chromium will-download cleanly into isolated tempDownloadDir)
    const downloadPromise = electronApp.evaluate(({ session }, targetDir) => {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('Timed out waiting for attribution CSV will-download event'))
        }, 10_000)
        session.defaultSession.once('will-download', (_event, item) => {
          const fileName = item.getFilename() || 'attribution.csv'
          const savePath = `${targetDir}/${fileName}`
          item.setSavePath(savePath)
          item.once('done', (_doneEvent, state) => {
            clearTimeout(timer)
            resolve({ state, fileName, savePath })
          })
        })
      })
    }, tempDownloadDir)

    await win.locator('[data-testid="attribution-export-csv-btn"]').click()
    const dlResult = await downloadPromise
    assertCondition(
      dlResult.state === 'completed',
      `Expected CSV download state 'completed', got '${dlResult.state}'`
    )
    const csvStat = fs.statSync(dlResult.savePath)
    assertCondition(
      csvStat.isFile() && csvStat.size > 40,
      `Expected exported CSV file to be non-empty, got ${csvStat.size} bytes`
    )

    // v1.9.0 Rebalance -> Portfolio X-Ray & Core Holdings Correlation Matrix tab
    const xrayTab = win.locator('[data-testid="rebalance-tab-xray"]')
    await xrayTab.waitFor({ state: 'visible', timeout: timeoutMs })
    await xrayTab.click()
    await win.locator('[data-testid="portfolio-xray-panel"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="xray-score-gauge"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="correlation-matrix-grid"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // Market Intel (lazy-loaded view with Research-First AgentDecisionWorkbench)
    await waitForMainReady(win, 'intel', timeoutMs)
    // Verify Cross-Asset Context card is immediately visible BEFORE opening composer/engine panels
    const crossAssetCard = win.locator('[data-testid="cross-asset-context-card"]')
    await crossAssetCard.scrollIntoViewIfNeeded()
    await crossAssetCard.waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="cross-asset-refresh-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    assertCondition(
      (await win.locator('[data-testid="agent-composer-panel"]').count()) === 0,
      'Expected AgentDecisionWorkbench composer collapsed by default'
    )
    assertCondition(
      (await win.locator('[data-testid="agent-engine-config-panel"]').count()) === 0,
      'Expected AgentDecisionWorkbench engine setup collapsed by default'
    )

    // Open Engine Setup panel -> assert Bind CLI bar & Trajectory Eval button
    const engineConfigBtn = win.locator('[data-testid="agent-engine-config-btn"]')
    await engineConfigBtn.scrollIntoViewIfNeeded()
    await engineConfigBtn.click()
    await win.locator('[data-testid="agent-bind-cli-bar"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="agent-run-eval-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // Open New Research composer panel -> assert Run & Copy Prompt buttons
    const newResearchBtn = win.locator('[data-testid="agent-new-research-btn"]')
    await newResearchBtn.scrollIntoViewIfNeeded()
    await newResearchBtn.click()
    await win.locator('[data-testid="agent-run-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="agent-copy-prompt-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // v1.9.5 Quant Lab: 22-Strategy Consensus Bar + Equal/Posterior Weight Toggle + Why Selected / Why Now Provenance Badges
    const quantTabBtn = win.locator('[data-intel-tab="quant"]')
    await quantTabBtn.scrollIntoViewIfNeeded()
    await quantTabBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    await quantTabBtn.click()
    await win.locator('[data-testid="quant-lab-panel"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    const runScreenerBtn = win.locator('[data-testid="quant-run-screener-btn"]')
    await runScreenerBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    await runScreenerBtn.click()
    await win.locator('[data-testid^="screener-why-selected-"]').first().waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid^="screener-why-now-"]').first().waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid^="evidence-provenance-"]').first().waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // Open first screener item's Dossier to evaluate all 22 deterministic strategies on seeded 190-day bars
    await win.locator('[data-testid^="quant-open-dossier-"]').first().click()
    const dossierDrawer = win.locator('[data-testid="instrument-dossier-drawer"]')
    await dossierDrawer.waitFor({ state: 'visible', timeout: timeoutMs })
    const dossierCard = dossierDrawer.locator('[data-testid="dossier-strategies-patterns-card"]')
    await dossierCard.scrollIntoViewIfNeeded()
    await dossierCard.waitFor({ state: 'visible', timeout: timeoutMs })
    const dossierStratText = await dossierCard.innerText()
    assertCondition(
      dossierStratText.includes('22'),
      `Expected 22 strategies in AssetReviewDrawer dossier card, got: ${dossierStratText.slice(0, 200)}`
    )
    const drawerConsensusBar = dossierDrawer.locator('[data-testid="strategy-consensus-bar"]')
    await drawerConsensusBar.scrollIntoViewIfNeeded()
    await drawerConsensusBar.waitFor({ state: 'visible', timeout: timeoutMs })
    const drawerCountsText = await drawerConsensusBar
      .locator('[data-testid="strategy-consensus-counts"]')
      .innerText()
    assertCondition(
      drawerCountsText.includes('22'),
      `Expected 22 strategies in Dossier StrategyConsensusBar counts, got: ${drawerCountsText}`
    )
    await drawerConsensusBar.locator('[data-testid="strategy-consensus-weight-toggle"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await drawerConsensusBar.locator('[data-testid="strategy-consensus-mode-posterior"]').click()
    await drawerConsensusBar.locator('[data-testid="strategy-consensus-calibration-note"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.keyboard.press('Escape')
    await dossierDrawer.waitFor({ state: 'hidden', timeout: timeoutMs })

    // Verify QuantLabPanel StrategyConsensusBar + Equal Weight | Posterior Weighted toggle + Why Selected / Why Now rows
    const quantPanel = win.locator('[data-testid="quant-lab-panel"]')
    const consensusBar = quantPanel.locator('[data-testid="strategy-consensus-bar"]')
    await consensusBar.scrollIntoViewIfNeeded()
    await consensusBar.waitFor({ state: 'visible', timeout: timeoutMs })
    const consensusCountsText = await consensusBar
      .locator('[data-testid="strategy-consensus-counts"]')
      .innerText()
    assertCondition(
      consensusCountsText.includes('22'),
      `Expected 22 strategies in QuantLab StrategyConsensusBar counts, got: ${consensusCountsText}`
    )
    await consensusBar.locator('[data-testid="strategy-consensus-weight-toggle"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    const posteriorBtn = consensusBar.locator('[data-testid="strategy-consensus-mode-posterior"]')
    await posteriorBtn.click()
    await win.waitForFunction(
      () =>
        document
          .querySelector(
            '[data-testid="quant-lab-panel"] [data-testid="strategy-consensus-mode-posterior"]'
          )
          ?.getAttribute('aria-pressed') === 'true',
      undefined,
      { timeout: timeoutMs }
    )
    await win.evaluate(() => {
      const main = document.querySelector('main')
      if (main) main.scrollTop = 0
    })
    await captureVerificationScreenshot('v195_verify_strategies_consensus.png')
    await consensusBar.locator('[data-testid="strategy-consensus-mode-equal"]').click()

    // v1.8.1 TitleBar index chip drill-down -> Global Market Trends board & Base-100 comparison chart
    const csi300Chip = win.locator('[data-testid="titlebar-index-chip-CSI300"]')
    await csi300Chip.waitFor({ state: 'visible', timeout: timeoutMs })
    await csi300Chip.click()
    await win.locator('[data-testid="global-market-trends-board"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="global-index-compare-chart"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // Settings (lazy-loaded view; defaults to focused Appearance group)
    await waitForMainReady(win, 'settings', timeoutMs)
    await win.locator('[data-testid="settings-appearance-section"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    assertZeroRuntimeErrors('Journey 3 (Lazy Views & Annual Attribution Panel)')
    journeysPassed += 1
    log('Journey 3 passed.')

    // -----------------------------------------------------------------------
    // Journey 4 — Settings Subsystems (Appearance, Broker Sync, App Updater, MCP)
    // -----------------------------------------------------------------------
    log('Journey 4: verifying Settings subsystems (Appearance, Broker Sync, App Updater, MCP)...')

    // 4.0 Appearance: Experience Mode, UI Zoom, Tray Toggle, Accent Preset & Progressive Disclosure
    const appearanceSection = win.locator('[data-testid="settings-appearance-section"]')
    await appearanceSection.scrollIntoViewIfNeeded()
    await appearanceSection.waitFor({ state: 'visible', timeout: timeoutMs })

    await win.locator('[data-testid="experience-mode-simple"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="experience-mode-pro"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="settings-zoom-100"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const minimizeTrayToggle = win.locator('[data-testid="settings-minimize-tray-toggle"]')
    await minimizeTrayToggle.scrollIntoViewIfNeeded()
    await minimizeTrayToggle.waitFor({ state: 'visible', timeout: timeoutMs })

    // v1.9.5 Settings 4 Mini Visual Theme Preview Cards & 3-way P&L Color Palette
    for (const presetId of ['brass', 'slate', 'lavender', 'stone']) {
      const card = win.locator(`[data-testid="theme-preview-card-${presetId}"]`)
      await card.scrollIntoViewIfNeeded()
      await card.waitFor({ state: 'visible', timeout: timeoutMs })
    }
    await win.locator('[data-testid="theme-preview-card-slate"]').click()
    await win.waitForFunction(
      () => document.documentElement.dataset.accentPreset === 'slate',
      undefined,
      { timeout: timeoutMs }
    )
    await win.locator('[data-testid="theme-preview-card-brass"]').click()
    await win.waitForFunction(
      () => document.documentElement.dataset.accentPreset === 'brass',
      undefined,
      { timeout: timeoutMs }
    )

    const pnlColorSelector = win.locator('[data-testid="settings-pnl-color-selector"]')
    await pnlColorSelector.scrollIntoViewIfNeeded()
    await pnlColorSelector.waitFor({ state: 'visible', timeout: timeoutMs })
    const initialPnlColor = await win.evaluate(
      () => document.documentElement.dataset.pnlColor || 'cn_red_up'
    )
    for (const conv of ['cn_red_up', 'intl_green_up', 'kr_red_blue']) {
      await win.locator(`[data-testid="pnl-color-${conv}"]`).waitFor({
        state: 'visible',
        timeout: timeoutMs
      })
    }
    await win.locator('[data-testid="pnl-color-kr_red_blue"]').click()
    await win.waitForFunction(
      () => document.documentElement.dataset.pnlColor === 'kr_red_blue',
      undefined,
      { timeout: timeoutMs }
    )
    await captureVerificationScreenshot('v195_verify_themes_lansync.png')
    await win.locator(`[data-testid="pnl-color-${initialPnlColor}"]`).click()
    await win.waitForFunction(
      (expected) => document.documentElement.dataset.pnlColor === expected,
      initialPnlColor,
      { timeout: timeoutMs }
    )

    // Restore quantLab module toggle back off
    const quantLabToggleRestore = win.locator('[data-testid="advanced-module-toggle-quantLab"]')
    await quantLabToggleRestore.scrollIntoViewIfNeeded()
    await quantLabToggleRestore.click()

    const alertsJournalToggle = win.locator('[data-testid="advanced-module-toggle-alertsJournalNav"]')
    await alertsJournalToggle.scrollIntoViewIfNeeded()
    await alertsJournalToggle.waitFor({ state: 'visible', timeout: timeoutMs })
    await alertsJournalToggle.click()
    await win.waitForFunction(
      () => document.querySelectorAll('[data-nav-id]').length === 8,
      undefined,
      { timeout: timeoutMs }
    )
    // Restore alertsJournalNav back to false -> 6 sidebar items
    await alertsJournalToggle.click()
    await win.waitForFunction(
      () => document.querySelectorAll('[data-nav-id]').length === 6,
      undefined,
      { timeout: timeoutMs }
    )

    // 4a. Broker Sync (IBKR / Schwab / Firstrade tabs + Firstrade watcher toggle)
    await win.locator('[data-testid="settings-nav-sync"]').click()
    const brokerSection = win.locator('[data-testid="broker-sync-section"]')
    await brokerSection.scrollIntoViewIfNeeded()
    await brokerSection.waitFor({ state: 'visible', timeout: timeoutMs })

    await win.locator('[data-testid="broker-provider-tab-ibkr"]').click()
    await win.locator('[data-testid="broker-provider-panel-ibkr"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="broker-ibkr-token-input"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    const ibkrGatewayConfig = win.locator('[data-testid="broker-ibkr-gateway-config"]')
    await ibkrGatewayConfig.scrollIntoViewIfNeeded()
    await ibkrGatewayConfig.waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    await win.locator('[data-testid="broker-provider-tab-schwab"]').click()
    await win.locator('[data-testid="broker-provider-panel-schwab"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="broker-schwab-listener-status"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    await win.locator('[data-testid="broker-provider-tab-firstrade"]').click()
    await win.locator('[data-testid="broker-provider-panel-firstrade"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="broker-firstrade-watcher-bar"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="broker-firstrade-watcher-toggle"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // 4a-2. v1.9.2 Mobile Companion Sync (.gsproj), Zero-Secret Pairing QR & Encrypted Draft Inbox
    const mobileSyncSection = win.locator('[data-testid="mobile-sync-companion-section"]')
    await mobileSyncSection.scrollIntoViewIfNeeded()
    await mobileSyncSection.waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="mobile-proj-toggle"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="mobile-proj-demo-notice"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    const pairingQrCard = win.locator('[data-testid="mobile-pairing-qr-card"]')
    await pairingQrCard.scrollIntoViewIfNeeded()
    await pairingQrCard.waitFor({ state: 'visible', timeout: timeoutMs })
    const pairingQrSvg = win.locator('[data-testid="mobile-pairing-qr-svg"]')
    await pairingQrSvg.scrollIntoViewIfNeeded()
    await pairingQrSvg.waitFor({ state: 'visible', timeout: timeoutMs })
    const qrSvgAttrs = await pairingQrSvg.evaluate((svg) => {
      const rect = svg.querySelector('rect')
      const pathEl = svg.querySelector('path')
      return {
        bgFill: rect?.getAttribute('fill') ?? null,
        moduleFill: pathEl?.getAttribute('fill') ?? null,
        pathLen: (pathEl?.getAttribute('d') ?? '').length
      }
    })
    assertCondition(
      qrSvgAttrs.bgFill === '#FFFFFF' &&
        qrSvgAttrs.moduleFill === '#000000' &&
        qrSvgAttrs.pathLen > 50,
      `Expected high-contrast #FFFFFF/#000000 pairing QR SVG path, got ${JSON.stringify(qrSvgAttrs)}`
    )
    const draftInboxPanel = win.locator('[data-testid="mobile-draft-inbox-panel"]')
    await draftInboxPanel.scrollIntoViewIfNeeded()
    await draftInboxPanel.waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="mobile-draft-scan-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // v1.9.5 Opt-In LAN Wi-Fi 1-Tap Two-Way Sync Card & Strict Human Review Policy Notice
    const lanSyncCard = win.locator('[data-testid="mobile-lan-sync-card"]')
    await lanSyncCard.scrollIntoViewIfNeeded()
    await lanSyncCard.waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="mobile-lan-sync-toggle-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="mobile-proj-auto-republish-toggle"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="mobile-draft-human-review-notice"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // 4b. v1.9.3 Settings -> Agent renders MCP Control Center FIRST on top, followed by App Updater
    await win.locator('[data-testid="settings-nav-agent"]').click()
    const mcpSection = win.locator('[data-testid="settings-mcp-permission-section"]')
    await mcpSection.waitFor({ state: 'visible', timeout: timeoutMs })
    const updaterSection = win.locator('[data-testid="settings-app-updater-section"]')
    await updaterSection.waitFor({ state: 'visible', timeout: timeoutMs })
    const agentSectionOrder = await win.evaluate(() => {
      const mcp = document.querySelector('[data-testid="settings-mcp-permission-section"]')
      const updater = document.querySelector('[data-testid="settings-app-updater-section"]')
      if (!mcp || !updater) return null
      return {
        mcpTop: mcp.getBoundingClientRect().top,
        updaterTop: updater.getBoundingClientRect().top,
        mcpPrecedesUpdater: Boolean(mcp.compareDocumentPosition(updater) & Node.DOCUMENT_POSITION_FOLLOWING)
      }
    })
    assertCondition(
      Boolean(
        agentSectionOrder &&
          agentSectionOrder.mcpPrecedesUpdater &&
          agentSectionOrder.mcpTop < agentSectionOrder.updaterTop
      ),
      `Expected settings-mcp-permission-section FIRST above settings-app-updater-section, got ${JSON.stringify(agentSectionOrder)}`
    )
    await updaterSection.scrollIntoViewIfNeeded()
    assertCondition(
      (await win.locator('[data-testid="settings-app-updater-section"]').count()) === 1,
      'Expected exactly 1 unified updater section in Settings -> Agent'
    )
    assertCondition(
      (await win.locator('#github-update-section').count()) === 0,
      'Found forbidden duplicate legacy #github-update-section in Settings'
    )
    await win.locator('[data-testid="updater-auto-check-checkbox"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    const autoDownloadCheckbox = win.locator('[data-testid="updater-auto-download-checkbox"]')
    await autoDownloadCheckbox.waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="updater-check-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    const initialAutoDownload = await autoDownloadCheckbox.isChecked()
    await autoDownloadCheckbox.click()
    await win.waitForFunction(
      (expected) => {
        const el = document.querySelector('[data-testid="updater-auto-download-checkbox"]')
        return Boolean(el && el instanceof HTMLInputElement && el.checked === expected)
      },
      !initialAutoDownload,
      { timeout: timeoutMs }
    )
    // Restore original toggle state cleanly
    await autoDownloadCheckbox.click()
    await win.waitForFunction(
      (expected) => {
        const el = document.querySelector('[data-testid="updater-auto-download-checkbox"]')
        return Boolean(el && el instanceof HTMLInputElement && el.checked === expected)
      },
      initialAutoDownload,
      { timeout: timeoutMs }
    )

    // 4c. Agent & MCP controls in Settings (incl. v1.9.0 Emergency Kill Switch & Domain Permission Matrix)
    const mcpKillSwitchBtn = win.locator('[data-testid="mcp-kill-switch-btn"]')
    await mcpKillSwitchBtn.scrollIntoViewIfNeeded()
    await mcpKillSwitchBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    const mcpRatioMode = win.locator('[data-testid="mcp-mode-privacy_ratio_only"]')
    await mcpRatioMode.scrollIntoViewIfNeeded()
    await mcpRatioMode.waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="mcp-mode-full_amounts"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="mcp-mode-full_control"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    const domainPanel = win.locator('[data-testid="mcp-domain-permissions-panel"]')
    await domainPanel.scrollIntoViewIfNeeded()
    await domainPanel.waitFor({ state: 'visible', timeout: timeoutMs })
    for (const domainKey of [
      'ledgerRead',
      'ledgerWrite',
      'marketSync',
      'wealthPlanning',
      'brokerReadPreview',
      'liveTradeApproval'
    ]) {
      await win.locator(`[data-testid="mcp-domain-${domainKey}"]`).waitFor({
        state: 'visible',
        timeout: timeoutMs
      })
    }
    await win.locator('[data-testid="mcp-save-settings-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="mcp-audit-log-panel"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // v1.9.4 Collapsible MCP Developer Config starts collapsed in live browser, expands on click, and shows 32/46 (zero stale 21)
    const mcpDevToggle = win.locator('[data-testid="mcp-dev-advanced-toggle"]')
    await mcpDevToggle.scrollIntoViewIfNeeded()
    await mcpDevToggle.waitFor({ state: 'visible', timeout: timeoutMs })
    assertCondition(
      (await mcpDevToggle.getAttribute('aria-expanded')) === 'false',
      'Expected mcp-dev-advanced-toggle to start collapsed (aria-expanded="false") in live browser'
    )
    await mcpDevToggle.click()
    await win.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="mcp-dev-advanced-toggle"]')
        return Boolean(el && el.getAttribute('aria-expanded') === 'true')
      },
      undefined,
      { timeout: timeoutMs }
    )
    const mcpExpandedText = await mcpSection.innerText()
    assertCondition(
      mcpExpandedText.includes('32') && mcpExpandedText.includes('46'),
      `Expected accurate 32/46 MCP tool count in Settings -> Agent, got: ${mcpExpandedText.slice(0, 400)}`
    )
    assertCondition(
      !/\b21\b/.test(mcpExpandedText),
      `Found stale 21 MCP tool count in Settings -> Agent: ${mcpExpandedText.slice(0, 400)}`
    )
    await mcpDevToggle.click()
    await win.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="mcp-dev-advanced-toggle"]')
        return Boolean(el && el.getAttribute('aria-expanded') === 'false')
      },
      undefined,
      { timeout: timeoutMs }
    )

    // 4d. v1.9.2 SQLite Storage Health & Maintenance (VACUUM / WAL Checkpoint) & v1.9.5 Readable ZIP Export in Settings -> Data
    await win.locator('[data-testid="settings-nav-data"]').click()
    const exportZipBtn = win.locator('[data-testid="settings-export-portable-zip-btn"]')
    await exportZipBtn.scrollIntoViewIfNeeded()
    await exportZipBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    const sqliteMaintCard = win.locator('[data-testid="sqlite-maintenance-card"]')
    await sqliteMaintCard.scrollIntoViewIfNeeded()
    await sqliteMaintCard.waitFor({ state: 'visible', timeout: timeoutMs })
    const sqliteMaintRunBtn = win.locator('[data-testid="sqlite-maintenance-run-btn"]')
    await sqliteMaintRunBtn.scrollIntoViewIfNeeded()
    await sqliteMaintRunBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    await sqliteMaintRunBtn.click()
    await win.waitForFunction(
      () => {
        const card = document.querySelector('[data-testid="sqlite-maintenance-card"]')
        if (!card || !(card instanceof HTMLElement)) return false
        const text = card.innerText || ''
        return /\bok\b/i.test(text) && text.includes('WAL')
      },
      undefined,
      { timeout: timeoutMs }
    )

    assertZeroRuntimeErrors('Journey 4 (Settings Subsystems)')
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

    // Wait for PIN setup to persist and Lock Now / TitleBar Lock buttons to appear
    const lockNowBtn = win.locator('[data-testid="pin-lock-now-btn"]')
    await lockNowBtn.waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="titlebar-lock-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // Trigger Lock
    await lockNowBtn.click()
    await win.locator('[data-testid="lock-screen"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const pinInput = win.locator('#vault-pin-input')
    await pinInput.waitFor({ state: 'visible', timeout: timeoutMs })

    // Assert sensitive portfolio UI is completely unmounted/hidden while locked
    assertCondition(
      (await win.locator('[data-nav-id]').count()) === 0,
      'Sidebar navigation remained mounted while LockScreen is active'
    )
    assertCondition(
      (await win.locator('[data-testid="demo-profile-banner"]').count()) === 0,
      'DemoProfileBanner remained mounted while LockScreen is active'
    )
    assertCondition(
      (await win.locator('[data-testid="settings-security-section"]').count()) === 0,
      'Settings view remained mounted while LockScreen is active'
    )
    const lockedBodyText = await win.locator('body').innerText()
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
    await win.locator('[data-testid="titlebar-lock-btn"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })
    await win.locator('[data-testid="demo-profile-banner"]').waitFor({
      state: 'visible',
      timeout: timeoutMs
    })

    // Navigate to Overview to verify unlocked portfolio data reloads cleanly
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
