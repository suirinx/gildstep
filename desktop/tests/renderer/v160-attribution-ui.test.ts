import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_APP_SETTINGS,
  type AnnualAttributionReport,
  type BootstrapState,
  type SecurityStatus
} from '../../src/shared/types/domain'
import type { FolioApi, IpcResult } from '../../src/shared/types/ipc'
import {
  ANNUAL_ATTRIBUTION_PRIVACY_MASK,
  computeAnnualAttributionPure
} from '../../src/shared/engine/annualAttribution'
import { setRendererLocale } from '../../src/renderer/i18n'
import { createAppStore, useAppStore } from '../../src/renderer/stores/useAppStore'
import { AnnualAttributionPanel } from '../../src/renderer/components/v16/AnnualAttributionPanel'
import { RebalanceView } from '../../src/renderer/views/RebalanceView'

const originalStoreInitial = { ...useAppStore.getInitialState() }

const UNLOCKED_SEC: SecurityStatus = {
  lockConfigState: 'active',
  isLockEnabled: true,
  isLocked: false,
  privacyBlur: false,
  sessionEpoch: 2,
  failedAttempts: 0,
  lockedUntilIso: null
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function buildSampleReport(): AnnualAttributionReport {
  return computeAnnualAttributionPure({
    year: 2026,
    baseCurrency: 'CNY',
    asOfDate: '2026-12-14',
    snapshots: [
      { date: '2025-12-31', netWorthMinor: 60_000_000, bodExternalCashflowMinor: 0 },
      { date: '2026-06-30', netWorthMinor: 68_000_000, bodExternalCashflowMinor: 0 },
      { date: '2026-12-14', netWorthMinor: 74_800_000, bodExternalCashflowMinor: 0 }
    ],
    startHoldings: [
      {
        symbol: 'AAPL',
        market: 'US',
        assetClass: 'equity_us',
        currency: 'USD',
        marketValueLocalMinor: 5_000_000,
        fxRate: 7.0
      }
    ],
    endHoldings: [
      {
        symbol: 'AAPL',
        market: 'US',
        assetClass: 'equity_us',
        currency: 'USD',
        marketValueLocalMinor: 6_000_000,
        fxRate: 7.2
      }
    ],
    transactions: [
      {
        date: '2026-02-01',
        type: 'BUY',
        market: 'US',
        symbol: 'AAPL',
        currency: 'USD',
        quantity: 100,
        amountLocalMinor: 2_000_000,
        feeLocalMinor: 500,
        fxRate: 7.05
      },
      {
        date: '2026-06-10',
        type: 'SELL',
        market: 'US',
        symbol: 'AAPL',
        currency: 'USD',
        quantity: 50,
        amountLocalMinor: 900_000,
        feeLocalMinor: 500,
        fxRate: 7.1
      },
      {
        date: '2026-06-22',
        type: 'BUY',
        market: 'US',
        symbol: 'AAPL',
        currency: 'USD',
        quantity: 50,
        amountLocalMinor: 910_000,
        feeLocalMinor: 500,
        fxRate: 7.1
      },
      {
        date: '2026-09-01',
        type: 'DIVIDEND',
        market: 'US',
        symbol: 'AAPL',
        currency: 'USD',
        amountLocalMinor: 50_000,
        taxLocalMinor: 0,
        fxRate: 7.15
      }
    ],
    rebalanceInput: {
      baseCurrency: 'CNY',
      targets: { equity_us: 6000, cash: 4000 },
      currentBuckets: { equity_us: 43_200_000, cash: 31_600_000 },
      recentTrades: [
        { date: '2026-12-01', bucketKey: 'equity_us', side: 'BUY', amountBaseMinor: 3_000_000 }
      ],
      asOfDate: '2026-12-14',
      lookbackDays: 30,
      locale: 'en'
    }
  })
}

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial)
  setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
  vi.restoreAllMocks()
})

describe('v1.6.0 Renderer Store Slice, Lock/Switch Purge & AnnualAttributionPanel SSR', () => {
  it('1. loads annual attribution via portfolioSlice, discards stale period replies, and purges atomically on lockApp & switchProfile', async () => {
    const report2026 = buildSampleReport()
    const report2025 = { ...report2026, period: 2025 as const }

    const first = createDeferred<IpcResult<AnnualAttributionReport>>()
    const second = createDeferred<IpcResult<AnnualAttributionReport>>()
    let callCount = 0

    const mockApi = {
      getAnnualAttribution: vi.fn(() => {
        callCount += 1
        return callCount === 1 ? first.promise : second.promise
      }),
      lock: vi.fn(async () => ({
        ok: true as const,
        data: { ...UNLOCKED_SEC, isLocked: true, sessionEpoch: 3 }
      })),
      switchProfile: vi.fn(
        async (): Promise<IpcResult<BootstrapState>> => ({
          ok: true,
          data: {
            appVersion: '1.6.0',
            activeProfile: 'real',
            ledgerGeneration: 2,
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
            dataSources: []
          }
        })
      ),
      getOverview: vi.fn(async () => ({ ok: false as const, error: 'NOT_FOUND' as const })),
      listGroups: vi.fn(async () => ({ ok: true as const, data: [] })),
      listAccounts: vi.fn(async () => ({ ok: true as const, data: [] })),
      listAssets: vi.fn(async () => ({ ok: true as const, data: [] })),
      listPositions: vi.fn(async () => ({ ok: true as const, data: [] })),
      listPendingFundSubscriptions: vi.fn(async () => ({ ok: true as const, data: [] })),
      listCashBalances: vi.fn(async () => ({ ok: true as const, data: [] })),
      listQuotes: vi.fn(async () => ({ ok: true as const, data: [] })),
      listFxRates: vi.fn(async () => ({ ok: true as const, data: [] })),
      listCards: vi.fn(async () => ({ ok: true as const, data: [] })),
      listStatements: vi.fn(async () => ({ ok: true as const, data: [] })),
      listStatementsWithRemaining: vi.fn(async () => ({ ok: true as const, data: [] })),
      listRecurringObligations: vi.fn(async () => ({ ok: true as const, data: [] })),
      listObligationInstances: vi.fn(async () => ({ ok: true as const, data: [] })),
      getCashMetrics: vi.fn(async () => ({ ok: false as const, error: 'NOT_FOUND' as const })),
      listAlertRules: vi.fn(async () => ({ ok: true as const, data: [] })),
      listAlertEvents: vi.fn(async () => ({ ok: true as const, data: [] }))
    } as unknown as FolioApi

    const store = createAppStore(() => mockApi)
    store.setState({ security: UNLOCKED_SEC, activeProfile: 'real', ledgerGeneration: 1 })

    // Overlapping period calls: newer request wins, late older reply returns null & does not overwrite
    const p1 = store.getState().loadAnnualAttribution({ period: 2025 })
    const p2 = store.getState().loadAnnualAttribution({ period: 2026 })

    second.resolve({ ok: true, data: report2026 })
    expect((await p2)?.ok).toBe(true)
    expect(store.getState().annualAttributionReport).toBe(report2026)

    first.resolve({ ok: true, data: report2025 })
    expect(await p1).toBeNull()
    expect(store.getState().annualAttributionReport).toBe(report2026)
    expect(store.getState().loadingAnnualAttribution).toBe(false)

    // Lock must atomically purge annualAttributionReport, error, and busy flag
    await store.getState().lockApp()
    expect(store.getState().security.isLocked).toBe(true)
    expect(store.getState().annualAttributionReport).toBeNull()
    expect(store.getState().annualAttributionError).toBeNull()
    expect(store.getState().loadingAnnualAttribution).toBe(false)

    // Profile switch must also purge annualAttributionReport atomically
    const switchStore = createAppStore(() => mockApi)
    switchStore.setState({
      security: UNLOCKED_SEC,
      activeProfile: 'real',
      ledgerGeneration: 1,
      annualAttributionReport: report2026,
      annualAttributionError: 'stale err'
    })
    await switchStore.getState().switchProfile('real')
    expect(switchStore.getState().activeProfile).toBe('real')
    expect(switchStore.getState().annualAttributionReport).toBeNull()
    expect(switchStore.getState().annualAttributionError).toBeNull()
    expect(switchStore.getState().loadingAnnualAttribution).toBe(false)
  })

  it('2. renders AnnualAttributionPanel and RebalanceView tabs cleanly in zh-CN & en with privacy mask', () => {
    const sampleReport = buildSampleReport()

    for (const locale of ['en', 'zh-CN'] as const) {
      setRendererLocale(locale)
      useAppStore.getInitialState().localeState = {
        preference: locale,
        resolvedLocale: locale,
        systemLocale: locale
      }
      useAppStore.getInitialState().annualAttributionReport = sampleReport
      useAppStore.getInitialState().security = { ...UNLOCKED_SEC, privacyBlur: true }

      const maskedHtml = renderToStaticMarkup(
        React.createElement(AnnualAttributionPanel, {
          viewScope: 'investment',
          groupScopeKey: 'ALL'
        })
      )
      expect(maskedHtml).toContain('data-testid="annual-attribution-panel"')
      expect(maskedHtml).toContain('data-testid="attribution-period-select"')
      expect(maskedHtml).toContain('data-testid="attribution-kpi-strip"')
      expect(maskedHtml).toContain('data-testid="attribution-waterfall-chart"')
      expect(maskedHtml).toContain('data-testid="attribution-fx-table"')
      expect(maskedHtml).toContain('data-testid="attribution-realized-pnl-section"')
      expect(maskedHtml).toContain('data-testid="attribution-wash-sale-section"')
      expect(maskedHtml).toContain('data-testid="attribution-tax-disclaimer"')
      expect(maskedHtml).toContain('data-testid="attribution-rebalance-progress"')
      expect(maskedHtml).toContain('AAPL')
      expect(maskedHtml).toContain(ANNUAL_ATTRIBUTION_PRIVACY_MASK)
      expect(maskedHtml).not.toContain('748,000.00')
      if (locale === 'en') {
        expect(maskedHtml).not.toMatch(/\p{Script=Han}/u)
      }
    }

    // RebalanceView exposes both tabs and preserves empty state in simulator tab
    setRendererLocale('en')
    useAppStore.getInitialState().localeState = {
      preference: 'en',
      resolvedLocale: 'en',
      systemLocale: 'en'
    }
    const rebalHtml = renderToStaticMarkup(
      React.createElement(RebalanceView, {
        viewScope: 'investment',
        groupScopeKey: 'ALL',
        displayCurrency: 'CNY'
      })
    )
    expect(rebalHtml).toContain('data-testid="rebalance-tab-simulator"')
    expect(rebalHtml).toContain('data-testid="rebalance-tab-attribution"')
    expect(rebalHtml).not.toMatch(/\p{Script=Han}/u)
  })
})
