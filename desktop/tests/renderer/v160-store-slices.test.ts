import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_APP_SETTINGS,
  type BootstrapState,
  type BrokerSyncStatusSnapshot,
  type CustomStrategyListResult,
  type IncomeCalendarResult,
  type McpPendingApprovalRecord,
  type PortfolioSummary,
  type PrewarmFunnelUniverseResult,
  type QuantScreenerResult,
  type ReturnCalendarResult,
  type ScreeningFunnelResult,
  type SecurityStatus,
  type SymbolCatalystResponse
} from '../../src/shared/types/domain'
import type { FolioApi, IpcResult } from '../../src/shared/types/ipc'
import { setRendererLocale } from '../../src/renderer/i18n'
import App, { DEFAULT_VIEWS, LAZY_SECONDARY_VIEW_IDS } from '../../src/renderer/App'
import {
  BROKER_AND_UPDATER_SLICE_ACTION_KEYS,
  BROKER_LIVE_SLICE_ACTION_KEYS,
  createAppStore,
  EMPTY_SENSITIVE_SLICE,
  INITIAL_SECURITY_STATUS,
  isSecurityBlocked,
  PORTFOLIO_SLICE_ACTION_KEYS,
  QUANT_SLICE_ACTION_KEYS,
  RESEARCH_SLICE_ACTION_KEYS,
  RESET_ASYNC_BUSY_FLAGS,
  runApi,
  SECURITY_SLICE_ACTION_KEYS,
  WEALTH_PLANNER_SLICE_ACTION_KEYS,
  symbolCatalystKey,
  useAppStore
} from '../../src/renderer/stores/useAppStore'
import {
  acceptMonotonicSecurity,
  createRequestSeqTracker,
  RESETTABLE_REQUEST_SEQ_KEYS
} from '../../src/renderer/stores/slices/sharedTypes'

const originalStoreInitial = { ...useAppStore.getInitialState() }

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const UNLOCKED_SEC: SecurityStatus = {
  lockConfigState: 'active',
  isLockEnabled: true,
  isLocked: false,
  privacyBlur: false,
  sessionEpoch: 2,
  failedAttempts: 0,
  lockedUntilIso: null
}

function makeBootstrap(overrides?: Partial<BootstrapState>): BootstrapState {
  return {
    appVersion: '1.6.0',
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
      detectedSchemaVersion: 10,
      expectedSchemaVersion: 10
    },
    security: UNLOCKED_SEC,
    settings: DEFAULT_APP_SETTINGS,
    dataSources: [],
    ...overrides
  }
}

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial)
  setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
  vi.restoreAllMocks()
})

describe('v1.6.0 Modular Store Slices — Composition Parity & Budget', () => {
  it('keeps useAppStore.ts as a thin <500-line composition root with 100% disjoint, complete slice actions', () => {
    const source = readFileSync(
      new URL('../../src/renderer/stores/useAppStore.ts', import.meta.url),
      'utf8'
    )
    const lineCount = source.split(/\r?\n/).length
    expect(lineCount).toBeLessThan(500)

    const sliceKeyGroups = [
      SECURITY_SLICE_ACTION_KEYS,
      PORTFOLIO_SLICE_ACTION_KEYS,
      RESEARCH_SLICE_ACTION_KEYS,
      QUANT_SLICE_ACTION_KEYS,
      BROKER_AND_UPDATER_SLICE_ACTION_KEYS,
      BROKER_LIVE_SLICE_ACTION_KEYS,
      WEALTH_PLANNER_SLICE_ACTION_KEYS
    ]

    const seen = new Set<string>()
    for (const keys of sliceKeyGroups) {
      expect(keys.length).toBeGreaterThan(0)
      for (const key of keys) {
        expect(seen.has(key), `Duplicate action key across slices: ${key}`).toBe(false)
        seen.add(key)
      }
    }

    const store = createAppStore(() => undefined)
    const state = store.getState()
    const runtimeActionKeys = Object.entries(state)
      .filter(([, value]) => typeof value === 'function')
      .map(([key]) => key)
      .sort()

    expect(Array.from(seen).sort()).toEqual(runtimeActionKeys)
    expect(runtimeActionKeys.length).toBeGreaterThanOrEqual(190)
  })

  it('exports core helper primitives and isolates state/seq counters across store instances', () => {
    expect(symbolCatalystKey(' aapl ', 'US')).toBe('US:AAPL')
    expect(isSecurityBlocked(INITIAL_SECURITY_STATUS)).toBe(false)
    expect(isSecurityBlocked({ ...INITIAL_SECURITY_STATUS, isLocked: true })).toBe(true)
    expect(
      isSecurityBlocked({
        ...INITIAL_SECURITY_STATUS,
        lockConfigState: 'lock_config_corrupted'
      })
    ).toBe(true)

    const lockedEpoch3: SecurityStatus = {
      ...UNLOCKED_SEC,
      isLocked: true,
      sessionEpoch: 3
    }
    expect(acceptMonotonicSecurity(lockedEpoch3, { ...UNLOCKED_SEC, sessionEpoch: 2 })).toBeNull()
    expect(acceptMonotonicSecurity(lockedEpoch3, { ...UNLOCKED_SEC, sessionEpoch: 3 })).toBeNull()
    expect(
      acceptMonotonicSecurity(lockedEpoch3, { ...UNLOCKED_SEC, sessionEpoch: 4 })?.sessionEpoch
    ).toBe(4)

    const seqs = createRequestSeqTracker()
    const beforeLocale = seqs.next('locale')
    const beforeIncome = seqs.next('income')
    const beforeCatalyst = seqs.nextCatalystSeq('US:AAPL')
    expect(beforeCatalyst).toBe(1)
    seqs.resetAll()
    expect(seqs.current('locale')).toBe(beforeLocale)
    expect(seqs.current('income')).toBeGreaterThan(beforeIncome)
    expect(seqs.currentCatalystSeq('US:AAPL')).toBeUndefined()
    expect(RESETTABLE_REQUEST_SEQ_KEYS.length).toBe(33)

    const storeA = createAppStore(() => undefined)
    const storeB = createAppStore(() => undefined)
    storeA.getState().setActiveView('settings')
    storeA.getState().pushToast({ tone: 'info', title: 'Only A' })
    expect(storeB.getState().activeView).toBe('overview')
    expect(storeB.getState().toasts).toHaveLength(0)
    expect(typeof runApi).toBe('function')
  })
})

describe('v1.6.0 Modular Store Slices — Cross-Slice Actions & Stale-Request Guards', () => {
  it('wires portfolio, research, quant, and broker/updater slice actions and discards stale sequence replies', async () => {
    const firstIncome = createDeferred<IpcResult<IncomeCalendarResult>>()
    const secondIncome = createDeferred<IpcResult<IncomeCalendarResult>>()
    let incomeCalls = 0

    const mockScreener = {
      generatedAt: '2026-12-14T10:00:00Z',
      totalEvaluated: 20,
      results: []
    } as unknown as QuantScreenerResult

    const mockFunnel = {
      generatedAt: '2026-12-14T10:00:00Z',
      tiers: [],
      finalCandidates: []
    } as unknown as ScreeningFunnelResult

    const mockPrewarm: PrewarmFunnelUniverseResult = {
      totalTargets: 10,
      alreadyCachedCount: 5,
      syncedCount: 5,
      failedCount: 0,
      skippedCount: 0,
      durationMs: 420
    }

    const mockCatalyst: SymbolCatalystResponse = {
      symbol: 'MSFT',
      market: 'US',
      status: 'ok',
      items: [],
      sourcesTried: ['sec_edgar'],
      degradedReason: null,
      fetchedAt: '2026-12-14T10:00:00Z'
    }

    const mockBrokerStatus = {
      providers: [],
      lastUpdatedAt: '2026-12-14T10:00:00Z'
    } as unknown as BrokerSyncStatusSnapshot

    const mockApi = {
      getIncomeCalendar: vi.fn(() => {
        incomeCalls += 1
        return incomeCalls === 1 ? firstIncome.promise : secondIncome.promise
      }),
      screenQuantUniverse: vi.fn(async () => ({ ok: true as const, data: mockScreener })),
      runScreeningFunnel: vi.fn(async () => ({ ok: true as const, data: mockFunnel })),
      prewarmFunnelUniverse: vi.fn(async () => ({ ok: true as const, data: mockPrewarm })),
      getSymbolCatalysts: vi.fn(async () => ({ ok: true as const, data: mockCatalyst })),
      getBrokerSyncStatus: vi.fn(async () => ({ ok: true as const, data: mockBrokerStatus }))
    } as unknown as FolioApi

    const store = createAppStore(() => mockApi)
    store.setState({ security: UNLOCKED_SEC })

    // Overlapping income calendar calls: second reply wins, late first reply returns null & does not overwrite
    const p1 = store.getState().loadIncomeCalendar()
    const p2 = store.getState().loadIncomeCalendar()

    const newerCalendar = { asOfDate: '2026-12-14' } as unknown as IncomeCalendarResult
    const olderCalendar = { asOfDate: '2025-01-01' } as unknown as IncomeCalendarResult
    secondIncome.resolve({ ok: true, data: newerCalendar })
    expect((await p2)?.ok).toBe(true)
    expect(store.getState().incomeCalendar).toBe(newerCalendar)

    firstIncome.resolve({ ok: true, data: olderCalendar })
    expect(await p1).toBeNull()
    expect(store.getState().incomeCalendar).toBe(newerCalendar)
    expect(store.getState().loadingIncomeCalendar).toBe(false)

    // Quant slice actions
    await store.getState().runQuantScreener()
    await store.getState().runScreeningFunnel()
    await store.getState().prewarmFunnelUniverse()
    expect(store.getState().quantScreener).toBe(mockScreener)
    expect(store.getState().screeningFunnelResult).toBe(mockFunnel)
    expect(store.getState().funnelPrewarmState.lastResult).toEqual(mockPrewarm)
    expect(store.getState().funnelPrewarmState.loading).toBe(false)

    // Research slice catalyst & stream actions
    await store.getState().loadSymbolCatalysts('msft', 'US')
    expect(store.getState().symbolCatalystsByKey['US:MSFT']).toEqual(mockCatalyst)
    expect(store.getState().loadingSymbolCatalystsKey).toBeNull()

    store.getState().handleAgentStreamEvent({
      runId: 'run-v160',
      kind: 'analysis',
      phase: 'delta',
      provider: 'claude',
      symbol: 'MSFT',
      chunkText: 'Modular slice check',
      elapsedMs: 120,
      timestampIso: '2026-12-14T10:00:00Z'
    })
    expect(store.getState().agentStreamState.liveText).toBe('Modular slice check')

    // Broker & updater slice actions
    await store.getState().loadBrokerSyncStatus()
    expect(store.getState().brokerSyncStatus).toBe(mockBrokerStatus)

    store.getState().openBrokerSyncSection('schwab')
    expect(store.getState().activeView).toBe('settings')
    expect(store.getState().settingsInitialSection).toBe('broker_sync')
    expect(store.getState().brokerSyncInitialProvider).toBe('schwab')
  })

  it('purges 100% of sensitive data and busy flags across all slices on lockApp and switchProfile while preserving appUpdateState', async () => {
    const lockedReply: SecurityStatus = {
      ...UNLOCKED_SEC,
      isLocked: true,
      sessionEpoch: 3
    }
    const nextRealBoot = makeBootstrap({
      activeProfile: 'real',
      ledgerGeneration: 2,
      dbHealth: {
        ...makeBootstrap().dbHealth,
        profile: 'real',
        ledgerGeneration: 2
      }
    })

    const mockApi = {
      lock: vi.fn(async () => ({ ok: true as const, data: lockedReply })),
      switchProfile: vi.fn(async () => ({ ok: true as const, data: nextRealBoot }))
    } as unknown as FolioApi

    const store = createAppStore(() => mockApi)

    const populateSensitive = () => {
      store.setState({
        security: UNLOCKED_SEC,
        settings: DEFAULT_APP_SETTINGS,
        overview: { netWorthBaseMinor: 999_000 } as unknown as PortfolioSummary,
        quantScreener: { totalEvaluated: 5 } as unknown as QuantScreenerResult,
        customStrategies: {
          builtinCount: 10,
          customCount: 1,
          customStrategies: [],
          mergedStrategies: []
        } as CustomStrategyListResult,
        screeningFunnelResult: { finalCandidates: [] } as unknown as ScreeningFunnelResult,
        brokerSyncStatus: { providers: [] } as unknown as BrokerSyncStatusSnapshot,
        mcpPendingApprovals: [
          {
            approvalId: 'appr-1',
            toolName: 'reverse_ledger_transaction',
            actionSummary: 'Secret summary',
            impactDetail: 'Secret impact',
            riskLevel: 'critical',
            status: 'pending',
            requestedAt: '2026-12-14T00:00:00Z',
            expiresAt: '2026-12-14T00:05:00Z'
          } satisfies McpPendingApprovalRecord
        ],
        symbolCatalystsByKey: {
          'US:AAPL': {
            symbol: 'AAPL',
            market: 'US',
            status: 'ok',
            items: [],
            sourcesTried: [],
            degradedReason: null,
            fetchedAt: '2026-12-14T00:00:00Z'
          }
        },
        agentStreamState: {
          ...EMPTY_SENSITIVE_SLICE.agentStreamState,
          activeRunId: 'run-secret',
          liveText: 'Sensitive live output'
        },
        loadingOverview: true,
        runningQuantScreener: true,
        loadingBrokerSync: true,
        loadingAgentWorkbench: true,
        activeModal: 'quick_transaction',
        modalPayload: { draftAmount: 123456 },
        toasts: [{ id: 't1', tone: 'info', title: 'Sensitive toast' }],
        appUpdateState: {
          settings: { autoCheckOnStartup: true, autoDownloadUpdates: false },
          download: {
            status: 'available',
            targetVersion: '1.6.0',
            assetName: 'Gildstep-Setup-1.6.0.exe',
            isPortableRuntime: false,
            downloadedBytes: 0,
            totalBytes: 100,
            progressPct: 0,
            sha256Verified: false,
            downloadedPath: null,
            backupPathBeforeUpgrade: null,
            errorMessage: null,
            updatedAt: '2026-12-14T00:00:00Z'
          },
          lastCheck: null
        }
      })
    }

    // 1. Lock purge invariant
    populateSensitive()
    await store.getState().lockApp()

    const afterLock = store.getState()
    expect(afterLock.security.isLocked).toBe(true)
    expect(afterLock.security.sessionEpoch).toBe(3)
    for (const [key, expectedEmpty] of Object.entries(EMPTY_SENSITIVE_SLICE)) {
      expect(afterLock[key as keyof typeof EMPTY_SENSITIVE_SLICE], `lockApp purge ${key}`).toEqual(
        expectedEmpty
      )
    }
    for (const [key, expectedIdle] of Object.entries(RESET_ASYNC_BUSY_FLAGS)) {
      expect(
        afterLock[key as keyof typeof RESET_ASYNC_BUSY_FLAGS],
        `lockApp reset busy ${key}`
      ).toEqual(expectedIdle)
    }
    expect(afterLock.activeModal).toBeNull()
    expect(afterLock.modalPayload).toBeNull()
    expect(afterLock.toasts).toEqual([])
    // Non-sensitive app updater state survives lock
    expect(afterLock.appUpdateState?.download.targetVersion).toBe('1.6.0')

    // 2. Profile reload / ledgerGeneration switch purge invariant (real ledger only; demo is disabled)
    populateSensitive()
    await store.getState().switchProfile('real')

    const afterSwitch = store.getState()
    expect(afterSwitch.activeProfile).toBe('real')
    expect(afterSwitch.ledgerGeneration).toBe(2)
    expect(afterSwitch.overview).toBeNull()
    expect(afterSwitch.quantScreener).toBeNull()
    expect(afterSwitch.customStrategies).toBeNull()
    expect(afterSwitch.brokerSyncStatus).toBeNull()
    expect(afterSwitch.mcpPendingApprovals).toEqual([])
    expect(afterSwitch.symbolCatalystsByKey).toEqual({})
    expect(afterSwitch.agentStreamState.liveText).toBe('')
    expect(afterSwitch.loadingOverview).toBe(false)
    expect(afterSwitch.runningQuantScreener).toBe(false)
    expect(afterSwitch.loadingBrokerSync).toBe(false)
    expect(afterSwitch.activeModal).toBeNull()
    expect(afterSwitch.appUpdateState?.download.targetVersion).toBe('1.6.0')
  })

  it('wires loadReturnCalendar and editLedgerActivity in wealthPlannerSlice and purges returnCalendar on lock & switchProfile', async () => {
    const sampleCal: ReturnCalendarResult = {
      year: 2026,
      month: 12,
      currency: 'CNY',
      scope: 'net_worth',
      availableYears: [2026],
      days: [],
      months: [],
      monthSummary: {
        totalPnlBaseMinor: 500_00,
        returnPct: 1.25,
        positiveDays: 3,
        negativeDays: 1,
        flatDays: 0,
        winRatePct: 75,
        bestDay: null,
        worstDay: null
      },
      yearSummary: {
        totalPnlBaseMinor: 500_00,
        returnPct: 1.25,
        positiveDays: 3,
        negativeDays: 1,
        winRatePct: 75
      }
    }

    const nextRealBoot = makeBootstrap({
      activeProfile: 'real',
      ledgerGeneration: 3,
      dbHealth: {
        ...makeBootstrap().dbHealth,
        profile: 'real',
        ledgerGeneration: 3
      }
    })

    const mockApi = {
      getReturnCalendar: vi.fn(async () => ({ ok: true as const, data: sampleCal })),
      editLedgerActivity: vi.fn(async () => ({
        ok: true as const,
        data: { reversedEventId: 'rev-1', newEventId: 'new-1', originalEventId: 'orig-1' }
      })),
      getOverview: vi.fn(async () => ({ ok: false as const, error: 'NOT_FOUND' as const, message: 'skip' })),
      lock: vi.fn(async () => ({
        ok: true as const,
        data: { ...UNLOCKED_SEC, isLocked: true, sessionEpoch: 3 }
      })),
      switchProfile: vi.fn(async () => ({ ok: true as const, data: nextRealBoot }))
    } as unknown as FolioApi

    const store = createAppStore(() => mockApi)
    store.setState({ security: UNLOCKED_SEC, viewScope: 'net_worth', groupScopeKey: 'ALL' })

    const calRes = await store.getState().loadReturnCalendar({ year: 2026, month: 12 })
    expect(calRes?.ok).toBe(true)
    expect(store.getState().returnCalendar).toEqual(sampleCal)
    expect(store.getState().loadingReturnCalendar).toBe(false)

    const editRes = await store.getState().editLedgerActivity({
      eventId: 'orig-1',
      amountMinor: 10_000_00
    })
    expect(editRes?.ok).toBe(true)
    expect(store.getState().snapshotRevision).toBe(1)

    await store.getState().lockApp()
    expect(store.getState().returnCalendar).toBeNull()
    expect(store.getState().loadingReturnCalendar).toBe(false)

    store.setState({ security: UNLOCKED_SEC, returnCalendar: sampleCal, loadingReturnCalendar: true })
    await store.getState().switchProfile('real')
    expect(store.getState().returnCalendar).toBeNull()
    expect(store.getState().loadingReturnCalendar).toBe(false)
  })
})

describe('v1.6.0 Renderer App.tsx Lazy-Loading & Synchronous First-Paint Gates', () => {
  it('code-splits all 12 secondary views with React.lazy while keeping OverviewView eager for first paint', () => {
    const reactLazySymbol = Symbol.for('react.lazy')
    expect(typeof DEFAULT_VIEWS.overview).toBe('function')

    expect(LAZY_SECONDARY_VIEW_IDS).toHaveLength(12)
    expect(LAZY_SECONDARY_VIEW_IDS).toEqual(
      expect.arrayContaining(['market', 'tools'])
    )
    expect(LAZY_SECONDARY_VIEW_IDS).not.toContain('quota')
    for (const viewId of LAZY_SECONDARY_VIEW_IDS) {
      const comp = DEFAULT_VIEWS[viewId] as unknown as { $$typeof?: symbol }
      expect(comp.$$typeof, `${viewId} should be React.lazy`).toBe(reactLazySymbol)
    }
  })

  it('renders App synchronously for OverviewView without throwing or emoji icons', () => {
    Object.assign(useAppStore.getInitialState(), {
      bootstrapped: true,
      security: { ...INITIAL_SECURITY_STATUS },
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' }
    })
    setRendererLocale('en')
    const html = renderToStaticMarkup(React.createElement(App))
    expect(html).toContain('data-testid="nav-holdings"')
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u)
  })
})
