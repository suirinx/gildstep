import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import { SecurityGuard } from '../../src/main/security/guard'

const { createdWindows, BrowserWindowMock, screenEmitter, setActiveWorkArea } = vi.hoisted(() => {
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
    listenerCount(ev: string) {
      return this.map.get(ev)?.size ?? 0
    }
    emit(ev: string, ...args: unknown[]) {
      for (const fn of [...(this.map.get(ev) ?? [])]) {
        fn(...args)
      }
    }
  }

  let activeWorkArea = { x: 0, y: 0, width: 1920, height: 1040 }
  const screenEmitterInstance = new MiniEmitter()

  interface MockWin {
    emitter: MiniEmitter
    wcEmitter: MiniEmitter
    destroyed: boolean
    bounds: { x: number; y: number; width: number; height: number }
    setBounds: ReturnType<typeof vi.fn>
    setMinimumSize: ReturnType<typeof vi.fn>
    getBounds: () => { x: number; y: number; width: number; height: number }
    isDestroyed: () => boolean
    isMaximized: () => boolean
    isFullScreen: () => boolean
    show: ReturnType<typeof vi.fn>
    hide: ReturnType<typeof vi.fn>
    loadFile: ReturnType<typeof vi.fn>
    loadURL: ReturnType<typeof vi.fn>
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
  const BWMock = vi.fn(function (opts?: { x?: number; y?: number; width?: number; height?: number }) {
    const emitter = new MiniEmitter()
    const wcEmitter = new MiniEmitter()
    const win: MockWin = {
      emitter,
      wcEmitter,
      destroyed: false,
      bounds: {
        x: opts?.x ?? 0,
        y: opts?.y ?? 0,
        width: opts?.width ?? 1280,
        height: opts?.height ?? 800
      },
      setBounds: vi.fn((next: { x: number; y: number; width: number; height: number }) => {
        win.bounds = { ...next }
      }),
      setMinimumSize: vi.fn(),
      getBounds: () => ({ ...win.bounds }),
      isDestroyed: () => win.destroyed,
      isMaximized: () => false,
      isFullScreen: () => false,
      show: vi.fn(),
      hide: vi.fn(),
      loadFile: vi.fn(async () => undefined),
      loadURL: vi.fn(async () => undefined),
      on: (ev, fn) => emitter.on(ev, fn),
      once: (ev, fn) => emitter.once(ev, fn),
      webContents: {
        session: { webRequest: { onHeadersReceived: vi.fn() } },
        setWindowOpenHandler: vi.fn(),
        on: (ev, fn) => wcEmitter.on(ev, fn),
        once: (ev, fn) => wcEmitter.once(ev, fn)
      }
    }
    windows.push(win)
    return win
  })

  return {
    createdWindows: windows,
    BrowserWindowMock: BWMock,
    screenEmitter: screenEmitterInstance,
    setActiveWorkArea: (next: { x: number; y: number; width: number; height: number }) => {
      activeWorkArea = next
    },
    getActiveWorkArea: () => activeWorkArea
  }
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
  },
  screen: {
    on: (ev: string, fn: (...args: unknown[]) => void) => screenEmitter.on(ev, fn),
    removeListener: (ev: string, fn: (...args: unknown[]) => void) =>
      screenEmitter.removeListener(ev, fn),
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 720 } }),
    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 720 } })
  }
}))

import { createMainWindow } from '../../src/main/window/desktopShell'

const tempDirs: string[] = []

afterEach(() => {
  createdWindows.length = 0
  BrowserWindowMock.mockClear()
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('[P2-8] desktopShell display-removed clamping & listener cleanup', () => {
  it('clamps off-screen window back inside active display on display-removed and unsubscribes on closed', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-shell-disp-'))
    tempDirs.push(tmpDir)
    setActiveWorkArea({ x: 0, y: 0, width: 1280, height: 720 })

    const guard = new SecurityGuard({
      lockStore: new DeviceLockStore(resolveLockConfigPath(tmpDir)),
      getTrustedMainFrame: () => null,
      isPackaged: true,
      packagedRendererRoot: tmpDir
    })

    createMainWindow({
      preloadPath: path.join(tmpDir, 'preload.js'),
      rendererHtmlPath: path.join(tmpDir, 'index.html'),
      isPackaged: true,
      packagedRendererRoot: tmpDir,
      guard,
      isQuitting: () => true,
      deferLoad: true
    })

    expect(createdWindows).toHaveLength(1)
    const win = createdWindows[0]
    expect(screenEmitter.listenerCount('display-removed')).toBe(1)
    expect(screenEmitter.listenerCount('display-metrics-changed')).toBe(1)

    // Move window onto external secondary monitor (x: 2400)
    win.bounds = { x: 2400, y: 120, width: 1200, height: 700 }
    screenEmitter.emit('display-removed')

    expect(win.setBounds).toHaveBeenCalledWith({ x: 80, y: 20, width: 1200, height: 700 })
    expect(win.bounds).toEqual({ x: 80, y: 20, width: 1200, height: 700 })

    // Closing the window removes both screen listeners cleanly (zero leak!)
    win.emitter.emit('closed')
    expect(screenEmitter.listenerCount('display-removed')).toBe(0)
    expect(screenEmitter.listenerCount('display-metrics-changed')).toBe(0)
  })
})
