import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_APP_SETTINGS,
  type BootstrapState,
  type SecurityStatus
} from '../../src/shared/types/domain'
import type { FolioApi, IpcResult } from '../../src/shared/types/ipc'
import { createAppStore } from '../../src/renderer/stores/useAppStore'
import {
  AppErrorBoundary,
  classifySafeUiErrorTag
} from '../../src/renderer/components/common/AppErrorBoundary'

const UNLOCKED_SECURITY: SecurityStatus = {
  lockConfigState: 'disabled',
  isLockEnabled: false,
  isLocked: false,
  privacyBlur: false,
  sessionEpoch: 1,
  failedAttempts: 0,
  lockedUntilIso: null
}

function makeHealthyBootstrap(): BootstrapState {
  return {
    appVersion: '0.5.1',
    activeProfile: 'real',
    ledgerGeneration: 1,
    dbHealth: {
      state: 'healthy',
      profile: 'real',
      dbPath: 'data/gildstep.db',
      engineKind: 'node:sqlite',
      quarantineDir: null,
      writeGate: 'open',
      errorCode: null,
      message: null,
      detectedSchemaVersion: 6,
      expectedSchemaVersion: 6
    },
    security: UNLOCKED_SECURITY,
    settings: DEFAULT_APP_SETTINGS,
    dataSources: []
  }
}

describe('v0.5.1 Renderer Startup Resilience & ErrorBoundary', () => {
  it('flags PRELOAD_UNAVAILABLE cleanly when window.folioApi is absent', async () => {
    const store = createAppStore(() => undefined)
    await store.getState().bootstrap()
    expect(store.getState().bootstrapped).toBe(true)
    expect(store.getState().bootstrapping).toBe(false)
    expect(store.getState().bootstrapError).toBe('PRELOAD_UNAVAILABLE')
  })

  it('auto-retries once on transient bootstrap IPC throw and recovers cleanly', async () => {
    let calls = 0
    const mockApi = {
      getBootstrapState: vi.fn(async (): Promise<IpcResult<BootstrapState>> => {
        calls += 1
        if (calls === 1) {
          throw new Error("Error invoking remote method 'app:getBootstrap': No handler registered")
        }
        return { ok: true, data: makeHealthyBootstrap() }
      })
    } as unknown as FolioApi

    const store = createAppStore(() => mockApi)
    await store.getState().bootstrap()

    expect(calls).toBe(2)
    expect(store.getState().bootstrapped).toBe(true)
    expect(store.getState().bootstrapError).toBeNull()
    expect(store.getState().appVersion).toBe('0.5.1')
  })

  it('surfaces sanitized bootstrapError on persistent IPC failure and clears on subsequent manual retry', async () => {
    let fail = true
    const mockApi = {
      getBootstrapState: vi.fn(async (): Promise<IpcResult<BootstrapState>> => {
        if (fail) {
          return { ok: false, error: 'INTERNAL_ERROR', message: 'Secret 888888 CNY' }
        }
        return { ok: true, data: makeHealthyBootstrap() }
      })
    } as unknown as FolioApi

    const store = createAppStore(() => mockApi)
    await store.getState().bootstrap()

    expect(store.getState().bootstrapped).toBe(true)
    expect(store.getState().bootstrapError).toBe('INTERNAL_ERROR')

    fail = false
    await store.getState().bootstrap()
    expect(store.getState().bootstrapError).toBeNull()
    expect(store.getState().appVersion).toBe('0.5.1')
  })

  it('does NOT set bootstrapError when app is intentionally locked (LOCKED routes to LockScreen)', async () => {
    const mockApi = {
      getBootstrapState: vi.fn(async (): Promise<IpcResult<BootstrapState>> => ({
        ok: false,
        error: 'LOCKED',
        message: 'Application is locked'
      }))
    } as unknown as FolioApi

    const store = createAppStore(() => mockApi)
    await store.getState().bootstrap()

    expect(store.getState().security.isLocked).toBe(true)
    expect(store.getState().bootstrapError).toBeNull()
  })

  it('AppErrorBoundary.getDerivedStateFromError maps errors strictly to privacy-safe error tags', () => {
    const typeErr = new TypeError('Cannot read properties of undefined (reading balance 123456)')
    const derived = AppErrorBoundary.getDerivedStateFromError(typeErr)
    expect(derived.hasError).toBe(true)
    expect(derived.safeErrorTag).toBe('TypeError')
    expect(derived.safeErrorTag).not.toContain('123456')

    expect(classifySafeUiErrorTag(new Error('Confidential holdings list'))).toBe('Error')
    expect(classifySafeUiErrorTag('raw string with 999999')).toBe('RenderError')
  })
})
