import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_APP_SETTINGS,
  type CopilotThreadRecord,
  type PortfolioXrayResult,
  type WealthGoalProgress
} from '../../src/shared/types/domain'
import type { FolioApi } from '../../src/shared/types/ipc'
import { createAppStore } from '../../src/renderer/stores/useAppStore'

describe('v1.9.0 WealthPlanner Store Slice', () => {
  it('loads X-Ray/Copilot/Goals, supports view-tab deep-link navigation, and purges wealth state on lock', async () => {
    const mockXray: PortfolioXrayResult = {
      asOfDate: '2026-12-11',
      scope: 'investment',
      groupScopeKey: 'ALL',
      score: 88,
      passCount: 6,
      warnCount: 2,
      failCount: 0,
      checks: []
    }
    const mockGoals: WealthGoalProgress[] = []
    const mockThread: CopilotThreadRecord = {
      id: 'thr-1',
      title: 'Portfolio Check',
      contextScope: 'overview',
      messageCount: 0,
      createdAt: '2026-12-11T09:00:00Z',
      updatedAt: '2026-12-11T09:00:00Z'
    }
    const mockApi = {
      getPortfolioXray: vi.fn(async () => ({ ok: true as const, data: mockXray })),
      listWealthGoals: vi.fn(async () => ({ ok: true as const, data: mockGoals })),
      createCopilotThread: vi.fn(async () => ({ ok: true as const, data: mockThread })),
      lock: vi.fn(async () => ({
        ok: true as const,
        data: {
          lockConfigState: 'active' as const,
          isLockEnabled: true,
          isLocked: true,
          privacyBlur: false,
          sessionEpoch: 2,
          failedAttempts: 0,
          lockedUntilIso: null
        }
      }))
    } as unknown as FolioApi

    const store = createAppStore(() => mockApi)
    store.setState({
      settings: DEFAULT_APP_SETTINGS,
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    await store.getState().loadPortfolioXray()
    expect(store.getState().portfolioXray?.score).toBe(88)

    await store.getState().createCopilotThread({ title: 'Portfolio Check' })
    expect(store.getState().copilotThreads).toHaveLength(1)
    expect(store.getState().activeCopilotThreadId).toBe('thr-1')

    store.getState().navigateToViewTab('rebalance', 'xray')
    expect(store.getState().activeView).toBe('rebalance')
    expect(store.getState().pendingViewTab).toEqual({ view: 'rebalance', tab: 'xray' })
    store.getState().consumePendingViewTab()
    expect(store.getState().pendingViewTab).toBeNull()

    await store.getState().lockApp()
    expect(store.getState().portfolioXray).toBeNull()
    expect(store.getState().wealthGoals).toEqual([])
    expect(store.getState().copilotThreads).toEqual([])
    expect(store.getState().activeCopilotThreadId).toBeNull()
  })
})
