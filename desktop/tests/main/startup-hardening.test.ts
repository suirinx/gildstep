import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SqliteEngine,
  formatBackupTimestamp,
  getAutoBackupDayPrefix,
  inspectDailyPortfolioSnapshotFreshness
} from '../../src/main/db/engine'
import {
  initializeFreshDatabase,
  readDatabaseMetadata,
  runMigrationsIfNeededSync
} from '../../src/main/db/migrations'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import { SecurityGuard } from '../../src/main/security/guard'

const { createdWindows, BrowserWindowMock } = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => void
  class MiniEmitter {
    private map = new Map<string, Set<Handler>>()
    on(ev: string, fn: Handler) {
      const set = this.map.get(ev) ?? new Set()
      set.add(fn)
      this.map.set(ev, set)
      return this
    }
    once(ev: string, fn: Handler) {
      const wrapped: Handler = (...args) => {
        this.removeListener(ev, wrapped)
        fn(...args)
      }
      return this.on(ev, wrapped)
    }
    removeListener(ev: string, fn: Handler) {
      this.map.get(ev)?.delete(fn)
      return this
    }
    emit(ev: string, ...args: unknown[]) {
      for (const fn of [...(this.map.get(ev) ?? [])]) {
        fn(...args)
      }
    }
  }

  interface MockWin {
    emitter: MiniEmitter
    wcEmitter: MiniEmitter
    destroyed: boolean
    visible: boolean
    show: ReturnType<typeof vi.fn>
    hide: ReturnType<typeof vi.fn>
    loadFile: ReturnType<typeof vi.fn>
    loadURL: ReturnType<typeof vi.fn>
    isDestroyed: () => boolean
    isVisible: () => boolean
    on: (ev: string, fn: Handler) => unknown
    once: (ev: string, fn: Handler) => unknown
    webContents: {
      session: { webRequest: { onHeadersReceived: ReturnType<typeof vi.fn> } }
      setWindowOpenHandler: ReturnType<typeof vi.fn>
      on: (ev: string, fn: Handler) => unknown
      once: (ev: string, fn: Handler) => unknown
    }
  }

  const windows: MockWin[] = []

  const BWMock = vi.fn(function () {
    const emitter = new MiniEmitter()
    const wcEmitter = new MiniEmitter()
    const win: MockWin = {
      emitter,
      wcEmitter,
      destroyed: false,
      visible: false,
      show: vi.fn(() => {
        win.visible = true
      }),
      hide: vi.fn(() => {
        win.visible = false
      }),
      loadFile: vi.fn(async () => undefined),
      loadURL: vi.fn(async () => undefined),
      isDestroyed: () => win.destroyed,
      isVisible: () => win.visible,
      on: (ev, fn) => emitter.on(ev, fn),
      once: (ev, fn) => emitter.once(ev, fn),
      webContents: {
        session: {
          webRequest: {
            onHeadersReceived: vi.fn()
          }
        },
        setWindowOpenHandler: vi.fn(),
        on: (ev, fn) => wcEmitter.on(ev, fn),
        once: (ev, fn) => wcEmitter.once(ev, fn)
      }
    }
    windows.push(win)
    return win
  })

  return { createdWindows: windows, BrowserWindowMock: BWMock }
})

vi.mock('electron', () => ({
  BrowserWindow: BrowserWindowMock,
  Menu: { buildFromTemplate: vi.fn((tpl: unknown) => tpl) },
  Tray: vi.fn(),
  nativeImage: {
    createFromPath: vi.fn(() => ({ isEmpty: () => true })),
    createEmpty: vi.fn(() => ({}))
  },
  nativeTheme: { shouldUseDarkColors: false },
  powerMonitor: {
    on: vi.fn(),
    removeListener: vi.fn(),
    getSystemIdleTime: vi.fn(() => 0)
  }
}))

import {
  CHROMIUM_CACHE_DIRS,
  classifySafeConsoleErrorCode,
  clearGpuCrashSafeMode,
  createMainWindow,
  loadMainWindowContent,
  pruneStaleChromiumCachesOnVersionChange,
  recordGpuCrashSafeMode,
  resolveGpuAccelerationPolicy,
  shouldDisableHardwareAcceleration
} from '../../src/main/window/desktopShell'

describe('v0.5.1 Startup Hardening & Window Resilience', () => {
  afterEach(() => {
    createdWindows.length = 0
    BrowserWindowMock.mockClear()
    vi.useRealTimers()
  })

  it('prunes ONLY allowlisted Chromium cache dirs on version change and NEVER touches data/backups/security/logs', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-cache-prune-'))
    try {
      // Seed protected user dirs & files
      const protectedDirs = ['data', 'backups', 'security', 'logs', 'Partitions']
      for (const dir of protectedDirs) {
        const full = path.join(tmpRoot, dir)
        fs.mkdirSync(full, { recursive: true })
        fs.writeFileSync(path.join(full, 'keep.txt'), `protected-${dir}`, 'utf-8')
      }
      // Seed stale Chromium caches
      for (const cacheDir of CHROMIUM_CACHE_DIRS) {
        const full = path.join(tmpRoot, cacheDir)
        fs.mkdirSync(full, { recursive: true })
        fs.writeFileSync(path.join(full, 'stale.bin'), 'old-cache', 'utf-8')
      }

      // First run (no version marker yet -> treated as upgrade from older build)
      const first = pruneStaleChromiumCachesOnVersionChange(tmpRoot, '0.5.1')
      expect(first.skipped).toBe(false)
      expect(first.previousVersion).toBeNull()
      expect(first.cleared.sort()).toEqual([...CHROMIUM_CACHE_DIRS].sort())

      for (const cacheDir of CHROMIUM_CACHE_DIRS) {
        expect(fs.existsSync(path.join(tmpRoot, cacheDir))).toBe(false)
      }
      for (const dir of protectedDirs) {
        expect(fs.readFileSync(path.join(tmpRoot, dir, 'keep.txt'), 'utf-8')).toBe(
          `protected-${dir}`
        )
      }

      // Recreate a cache dir after 0.5.1 starts: subsequent 0.5.1 boot must skip pruning
      fs.mkdirSync(path.join(tmpRoot, 'GPUCache'), { recursive: true })
      const second = pruneStaleChromiumCachesOnVersionChange(tmpRoot, '0.5.1')
      expect(second.skipped).toBe(true)
      expect(second.previousVersion).toBe('0.5.1')
      expect(second.cleared).toEqual([])
      expect(fs.existsSync(path.join(tmpRoot, 'GPUCache'))).toBe(true)

      // Next version upgrade (0.5.1 -> 0.5.2) prunes again safely
      const third = pruneStaleChromiumCachesOnVersionChange(tmpRoot, '0.5.2')
      expect(third.skipped).toBe(false)
      expect(third.previousVersion).toBe('0.5.1')
      expect(third.cleared).toEqual(['GPUCache'])
      expect(fs.existsSync(path.join(tmpRoot, 'GPUCache'))).toBe(false)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('skips cache pruning gracefully when userDataDir does not exist yet', () => {
    const missing = path.join(os.tmpdir(), `gildstep-nonexistent-${Date.now()}`)
    const res = pruneStaleChromiumCachesOnVersionChange(missing, '0.5.1')
    expect(res.skipped).toBe(true)
    expect(res.cleared).toEqual([])
    expect(fs.existsSync(missing)).toBe(false)
  })

  it('classifies console errors strictly into fixed privacy-safe tokens without echoing amounts or paths', () => {
    expect(
      classifySafeConsoleErrorCode("Error invoking remote method 'app:getBootstrap': No handler registered")
    ).toBe('IPC_NO_HANDLER')
    expect(classifySafeConsoleErrorCode('TypeError: Cannot read properties of undefined (¥1,234,567)')).toBe(
      'TYPE_ERROR'
    )
    expect(classifySafeConsoleErrorCode('ReferenceError: foo is not defined')).toBe('REFERENCE_ERROR')
    expect(classifySafeConsoleErrorCode('Refused to execute inline script because it violates Content Security Policy')).toBe(
      'CSP_VIOLATION'
    )
    expect(classifySafeConsoleErrorCode('Failed to fetch dynamically imported module: C:\\Users\\secret\\a.js')).toBe(
      'CHUNK_LOAD'
    )
    const generic = classifySafeConsoleErrorCode('Balance 9876543.21 CNY in C:\\Users\\Alice\\gildstep.db')
    expect(generic).toBe('CONSOLE_ERR')
    expect(generic).not.toContain('9876543')
    expect(generic).not.toContain('Alice')
  })

  it('detects hardware acceleration disable flags from argv and env', () => {
    expect(shouldDisableHardwareAcceleration([], { GILDSTEP_DISABLE_GPU: 'true' })).toBe(true)
    expect(shouldDisableHardwareAcceleration([], { GILDSTEP_ENABLE_GPU: '1', FOLIO_DISABLE_GPU: '1' })).toBe(false)
    expect(shouldDisableHardwareAcceleration([], { GILDSTEP_DISABLE_GPU: '0', FOLIO_DISABLE_GPU: '1' })).toBe(false)
    expect(shouldDisableHardwareAcceleration(['Gildstep.exe'], {})).toBe(false)
    expect(shouldDisableHardwareAcceleration(['Gildstep.exe', '--disable-gpu'], {})).toBe(true)
    expect(shouldDisableHardwareAcceleration(['Gildstep.exe', '--safe-mode'], {})).toBe(true)
    expect(shouldDisableHardwareAcceleration(['Gildstep.exe'], { FOLIO_DISABLE_GPU: '1' })).toBe(
      true
    )
  })

  it('supports deferLoad, ready-to-show fallback timer, did-fail-load retry + fallback, and render-process-gone recovery', () => {
    vi.useFakeTimers()
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-win-resilience-'))
    try {
      const lockStore = new DeviceLockStore(resolveLockConfigPath(tmpRoot))
      const guard = new SecurityGuard({
        lockStore,
        getTrustedMainFrame: () => null,
        isPackaged: true
      })
      const logs: Array<[string, string | undefined]> = []

      const win = createMainWindow({
        preloadPath: 'C:\\app\\preload.js',
        rendererHtmlPath: 'C:\\app\\renderer\\index.html',
        isPackaged: true,
        packagedRendererRoot: 'C:\\app\\renderer',
        guard,
        isQuitting: () => false,
        deferLoad: true,
        readyShowFallbackMs: 2000,
        maxLoadRetries: 1,
        onSafeLog: (event, code) => logs.push([event, code])
      })

      const mockWin = createdWindows[0]
      expect(mockWin).toBeDefined()
      // With deferLoad: true, window has NOT loaded HTML before caller finishes IPC setup
      expect(mockWin.loadFile).not.toHaveBeenCalled()
      expect(mockWin.loadURL).not.toHaveBeenCalled()

      // Explicit load after IPC registration
      loadMainWindowContent(win, {
        isPackaged: true,
        rendererHtmlPath: 'C:\\app\\renderer\\index.html'
      })
      expect(mockWin.loadFile).toHaveBeenCalledTimes(1)

      // If ready-to-show never fires, fallback timer shows window so it cannot stay invisibly hung
      vi.advanceTimersByTime(2000)
      expect(mockWin.show).toHaveBeenCalledTimes(1)
      expect(logs).toContainEqual(['window_show_fallback', 'READY_TO_SHOW_TIMEOUT'])

      // Benign ERR_ABORTED (-3) must be ignored
      mockWin.wcEmitter.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'file:///index.html', true)
      expect(logs.some(([ev]) => ev === 'renderer_did_fail_load')).toBe(false)

      // Real load failure (-6) logs error code and schedules 1 automatic retry
      mockWin.wcEmitter.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///index.html', true)
      expect(logs).toContainEqual(['renderer_did_fail_load', '-6'])
      vi.advanceTimersByTime(500)
      expect(mockWin.loadFile).toHaveBeenCalledTimes(2)

      // Second real failure exhausts retries and loads inline fallback HTML instead of looping
      mockWin.wcEmitter.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///index.html', true)
      expect(mockWin.loadURL).toHaveBeenCalledTimes(1)
      expect(String(mockWin.loadURL.mock.calls[0][0])).toMatch(/^data:text\/html;charset=utf-8,/)

      // Renderer crash triggers sanitized log & recovery reload
      mockWin.wcEmitter.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
      expect(logs).toContainEqual(['renderer_process_gone', 'crashed'])
      vi.advanceTimersByTime(400)
      expect(mockWin.loadFile).toHaveBeenCalledTimes(3)

      // Error-level console message logs strictly sanitized token
      mockWin.wcEmitter.emit('console-message', {
        level: 'error',
        message: 'TypeError: secret 999999 CNY failed',
        lineNumber: 42
      })
      expect(logs).toContainEqual(['renderer_console_error', 'TYPE_ERROR'])
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('registers IPC handlers in src/main/index.ts strictly BEFORE creating/loading the main window', () => {
    const mainIndexSrc = fs.readFileSync(
      path.resolve(__dirname, '../../src/main/index.ts'),
      'utf-8'
    )
    const registerPos = mainIndexSrc.indexOf('ipcRuntime = registerIpcHandlers(')
    const createWinPos = mainIndexSrc.indexOf('mainWin = createWindowInstance()')
    expect(registerPos).toBeGreaterThan(-1)
    expect(createWinPos).toBeGreaterThan(-1)
    expect(registerPos).toBeLessThan(createWinPos)
  })

  it('v0.5.2 GPU policy defaults Windows 2D workbench to software safe mode, honors explicit opt-in/out, and persists crash safe-mode marker', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-gpu-policy-'))
    try {
      // 1. Windows default -> software safe mode (immune to virtual display GPU_crashed)
      const winDefault = resolveGpuAccelerationPolicy({
        userDataDir: tmpRoot,
        argv: ['Gildstep.exe'],
        env: {},
        platform: 'win32'
      })
      expect(winDefault).toEqual({
        disableHardwareAcceleration: true,
        reason: 'windows_2d_safe_default'
      })

      // 2. Non-Windows default without marker -> hardware default
      const macDefault = resolveGpuAccelerationPolicy({
        userDataDir: tmpRoot,
        argv: ['Gildstep'],
        env: {},
        platform: 'darwin'
      })
      expect(macDefault).toEqual({
        disableHardwareAcceleration: false,
        reason: 'hardware_default'
      })

      // 3. Explicit --enable-gpu / FOLIO_ENABLE_GPU=1 overrides Windows default
      expect(
        resolveGpuAccelerationPolicy({
          userDataDir: tmpRoot,
          argv: ['Gildstep.exe', '--enable-gpu'],
          env: {},
          platform: 'win32'
        })
      ).toEqual({
        disableHardwareAcceleration: false,
        reason: 'explicit_enable'
      })
      expect(
        resolveGpuAccelerationPolicy({
          userDataDir: tmpRoot,
          argv: ['Gildstep.exe'],
          env: { FOLIO_ENABLE_GPU: '1' },
          platform: 'win32'
        })
      ).toEqual({
        disableHardwareAcceleration: false,
        reason: 'explicit_enable'
      })

      const win = { userDataDir: tmpRoot, argv: [], platform: 'win32' as const }
      expect(resolveGpuAccelerationPolicy({
        ...win, env: { GILDSTEP_DISABLE_GPU: '1', FOLIO_ENABLE_GPU: '1' }
      }).reason).toBe('cli_or_env_flag')
      expect(resolveGpuAccelerationPolicy({ ...win, env: { GILDSTEP_ENABLE_GPU: '1' } }).reason).toBe('explicit_enable')
      expect(resolveGpuAccelerationPolicy({ ...win, env: { GILDSTEP_ENABLE_GPU: '0', FOLIO_ENABLE_GPU: '1' } }).reason).not.toBe('explicit_enable')

      // 4. Recording a GPU crash persists .gpu-safe-mode marker so even non-Windows falls back
      expect(recordGpuCrashSafeMode(tmpRoot, 'crashed')).toBe(true)
      expect(
        resolveGpuAccelerationPolicy({
          userDataDir: tmpRoot,
          argv: ['Gildstep'],
          env: {},
          platform: 'darwin'
        })
      ).toEqual({
        disableHardwareAcceleration: true,
        reason: 'prior_gpu_crash_marker'
      })

      // 5. Explicit --enable-gpu clears stale .gpu-safe-mode marker when user deliberately re-enables
      expect(
        resolveGpuAccelerationPolicy({
          userDataDir: tmpRoot,
          argv: ['Gildstep', '--enable-gpu'],
          env: {},
          platform: 'darwin'
        }).disableHardwareAcceleration
      ).toBe(false)
      expect(
        resolveGpuAccelerationPolicy({
          userDataDir: tmpRoot,
          argv: ['Gildstep'],
          env: {},
          platform: 'darwin'
        }).reason
      ).toBe('hardware_default')

      // 6. Explicit --disable-gpu / FOLIO_DISABLE_GPU=1 always disables with cli_or_env_flag
      expect(
        resolveGpuAccelerationPolicy({
          userDataDir: tmpRoot,
          argv: ['Gildstep', '--disable-gpu'],
          env: {},
          platform: 'darwin'
        })
      ).toEqual({
        disableHardwareAcceleration: true,
        reason: 'cli_or_env_flag'
      })

      // 7. clearGpuCrashSafeMode is idempotent
      expect(clearGpuCrashSafeMode(tmpRoot)).toBe(false)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('P0-01: runs real Schema v6 startup snapshot freshness query using valuation_as_of + base_currency without created_at SQL crash', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-p0-01-schema-'))
    const dbPath = path.join(tmpRoot, 'gildstep.db')
    const engine = new SqliteEngine(dbPath)
    try {
      initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })

      // Empty ledger needs no snapshot
      expect(inspectDailyPortfolioSnapshotFreshness(engine, '2026-12-12', 'CNY')).toEqual({
        hasLedgerEvents: false,
        needsSnapshot: false,
        existingCleanCount: 0,
        latestValuationAsOf: null
      })

      // Non-empty ledger triggers startup snapshot freshness query against portfolio_snapshots(valuation_as_of)
      engine.run(
        `INSERT INTO ledger_events (
          id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at
        ) VALUES ('evt-1', 'DEPOSIT', '2026-12-12', 1, 'manual', 'fp-1', '2026-12-12T00:10:00.000Z')`
      )
      const beforeSnap = inspectDailyPortfolioSnapshotFreshness(engine, '2026-12-12', 'CNY')
      expect(beforeSnap).toEqual({
        hasLedgerEvents: true,
        needsSnapshot: true,
        existingCleanCount: 0,
        latestValuationAsOf: null
      })

      // Clean snapshot for CNY satisfies freshness when quotes/FX are older
      engine.run(
        `INSERT INTO portfolio_snapshots (
          id, scope, group_scope_key, snapshot_date, base_currency, version, valuation_as_of,
          total_assets_minor, total_liabilities_minor, net_worth_minor, bod_external_cashflow_minor,
          nav_unit_micros, recalc_dirty, valuation_audit_json
        ) VALUES (
          'snap-1', 'net_worth', 'ALL', '2026-12-12', 'CNY', 1, '2026-12-12T02:00:00.000Z',
          500000, 0, 500000, 0, 1000000, 0, NULL
        )`
      )
      const freshCny = inspectDailyPortfolioSnapshotFreshness(engine, '2026-12-12', 'CNY')
      expect(freshCny).toEqual({
        hasLedgerEvents: true,
        needsSnapshot: false,
        existingCleanCount: 1,
        latestValuationAsOf: '2026-12-12T02:00:00.000Z'
      })

      // Different baseCurrency still needs snapshot
      expect(inspectDailyPortfolioSnapshotFreshness(engine, '2026-12-12', 'USD').needsSnapshot).toBe(
        true
      )

      // Newer FX rate invalidates clean snapshot freshness
      engine.run(
        `INSERT INTO fx_rates (pair, rate_micros, quote_at, fetched_at, source, manual_override_micros)
         VALUES ('USD/CNY', 7250000, '2026-12-12T03:00:00.000Z', '2026-12-12T03:00:00.000Z', 'test', NULL)`
      )
      expect(inspectDailyPortfolioSnapshotFreshness(engine, '2026-12-12', 'CNY').needsSnapshot).toBe(
        true
      )
    } finally {
      engine.close()
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('P0-01: unifies UTC auto-backup day prefix with formatBackupTimestamp and hardens main/index.ts startup boundaries & dev userData isolation', () => {
    // 2026-12-11T17:30:00Z is 2026-12-12 01:30 Asia/Shanghai — both helpers MUST agree on UTC date 20261211
    const crossMidnightDate = new Date('2026-12-11T17:30:00.000Z')
    const backupStamp = formatBackupTimestamp(crossMidnightDate)
    const dayPrefix = getAutoBackupDayPrefix(crossMidnightDate)
    expect(`auto-${backupStamp}-001.db`.startsWith(dayPrefix)).toBe(true)
    expect(dayPrefix).toBe('auto-20261211-')

    const mainIndexSrc = fs.readFileSync(
      path.resolve(__dirname, '../../src/main/index.ts'),
      'utf-8'
    )
    expect(mainIndexSrc).not.toContain('MAX(created_at)')
    expect(mainIndexSrc).toContain('inspectDailyPortfolioSnapshotFreshness')
    expect(mainIndexSrc).toContain('realSchemaStartupQueryOk')
    expect(mainIndexSrc).toContain('Gildstep-Dev')
    expect(mainIndexSrc).toContain('getAutoBackupDayPrefix')
    expect(mainIndexSrc).toContain("safeLog('startup_snapshot_phase_failed'")
    expect(mainIndexSrc).toContain("safeLog('startup_auto_backup_schedule_failed'")
    expect(mainIndexSrc).toContain("safeLog('scheduler_start_failed'")
  })

  it('P1-06: runs migration integrity & foreign-key checks BEFORE final commit so failed migrations roll back cleanly', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-mig-rollback-'))
    const dbPath = path.join(tmpRoot, 'test.db')
    const preMigDir = path.join(tmpRoot, 'pre-migration')
    const engine = new SqliteEngine(dbPath)
    try {
      initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
      // Simulate a DB at v5 running a buggy v5->v6 migration with disableForeignKeys=true that breaks FK integrity
      engine.run("UPDATE app_meta SET value_json = '5' WHERE key = 'schema_version'")

      expect(() =>
        runMigrationsIfNeededSync(engine, {
          preMigrationDir: preMigDir,
          targetVersion: 6,
          migrations: [
            {
              fromVersion: 5,
              toVersion: 6,
              disableForeignKeys: true,
              description: 'Intentional FK violation test migration',
              up: (eng) => {
                // Insert orphan account referencing nonexistent portfolio_group while FK enforcement is OFF
                eng.run(
                  `INSERT INTO accounts (
                    id, name, institution, account_type, default_currency,
                    is_liquid_cash, include_in_investment, group_id, notes, archived
                  ) VALUES (
                    'acc-orphan', 'Orphan', 'TestBank', 'bank', 'CNY', 1, 1, 'grp-does-not-exist', NULL, 0
                  )`
                )
              }
            }
          ]
        })
      ).toThrow(/Foreign key check failed/)

      // Transaction MUST have rolled back cleanly BEFORE commit!
      expect(readDatabaseMetadata(engine).schemaVersion).toBe(5)
      expect(engine.get<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM accounts WHERE id = 'acc-orphan'")?.cnt).toBe(
        0
      )
      expect(engine.pragmaForeignKeyCheck().ok).toBe(true)
    } finally {
      engine.close()
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('P1: applies startup proxy config fail-closed across all 4 sessions strictly before window creation', () => {
    const mainIndexSrc = fs.readFileSync(
      path.resolve(__dirname, '../../src/main/index.ts'),
      'utf-8'
    )
    const proxyApplyPos = mainIndexSrc.indexOf('const proxyResults = await Promise.allSettled(')
    const createWinPos = mainIndexSrc.indexOf('mainWin = createWindowInstance()')
    expect(proxyApplyPos).toBeGreaterThan(-1)
    expect(createWinPos).toBeGreaterThan(-1)
    expect(proxyApplyPos).toBeLessThan(createWinPos)

    expect(mainIndexSrc).toContain("quoteSessionClient!.applyProxyConfig(initialSettings.proxy)")
    expect(mainIndexSrc).toContain("intelService!.updateProxyConfig(initialSettings.proxy)")
    expect(mainIndexSrc).toContain("ocrService!.updateProxyConfig(initialSettings.proxy)")
    expect(mainIndexSrc).toContain("syncMirrorService!.updateProxyConfig(initialSettings.proxy)")
    expect(mainIndexSrc).toContain("safeLog('initial_proxy_apply_failed_closed'")
    expect(mainIndexSrc).toContain('ocrService.setProxyOutageBlocked(true)')
    expect(mainIndexSrc).toContain('syncMirrorService.setProxyOutageBlocked(true)')
    expect(mainIndexSrc).toContain('quoteSessionClient.applyProxyConfig(failClosedProxy)')
    expect(mainIndexSrc).toContain('intelService.updateProxyConfig(failClosedProxy)')
  })
})
