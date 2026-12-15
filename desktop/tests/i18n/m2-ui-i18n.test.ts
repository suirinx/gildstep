import { readFileSync } from 'node:fs'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resources, type AppLocale } from '../../src/shared/i18n'
import { computePortfolioRiskExposure, computeWatchlistNextActions } from '../../src/shared/engine/riskExposure'
import type { ResearchArtifactRecord, WatchlistItemRecord } from '../../src/shared/types/domain'
import type { FolioApi } from '../../src/shared/types/ipc'
import App, { type ViewSlotProps } from '../../src/renderer/App'
import { formatMoney, ledgerTextFor, setRendererLocale } from '../../src/renderer/i18n'
import { createAppStore, useAppStore } from '../../src/renderer/stores/useAppStore'
import { SettingsView } from '../../src/renderer/views/SettingsView'
import { OverviewView } from '../../src/renderer/views/OverviewView'
import { HoldingsView } from '../../src/renderer/views/HoldingsView'
import { MarketIntelView } from '../../src/renderer/views/MarketIntelView'
import { AgentDecisionWorkbench } from '../../src/renderer/components/v7/AgentDecisionWorkbench'
import { WatchlistPanel } from '../../src/renderer/components/v4/WatchlistPanel'

const targets = [
  'App',
  'components/layout/Sidebar',
  'components/layout/TitleBar',
  'components/layout/StatusBar',
  'components/layout/LockScreen',
  'components/layout/RecoveryScreen',
  'components/common/AppErrorBoundary',
  'components/common/EmptyState',
  'components/common/Badge',
  'components/common/Dialog',
  'components/common/MaskedNumberInput',
  'components/common/MaskedValue',
  'components/common/ToastStack',
  'components/common/CommandPaletteModal',
  'views/OverviewView',
  'components/v7/AttributionAndBucketsSection',
  'components/v7/RiskExposureBar',
  'components/analytics/AnalyticsPanelsSection',
  'components/analytics/BenchmarkBlendModal',
  'components/analytics/FireSimulatorPanel',
  'components/analytics/StressAndCorrelationPanel',
  'views/HoldingsView',
  'components/v7/ReconciliationLockPanel',
  'components/v4/LookthroughPanel',
  'components/v4/TaxonomyManagerPanel',
  'views/MarketIntelView',
  'components/v7/AgentDecisionWorkbench',
  'components/v4/WatchlistPanel',
  'views/SettingsView',
  'components/v7/V7SettingsSections',
  'components/settings/V5SettingsSections',
  'components/settings/SyncMirrorSection'
].map((name) => name + '.tsx').concat([
  'stores/useAppStore.ts', 'i18n/index.ts', 'i18n/instance.ts', 'components/analytics/useRiskText.ts'
])

const han = /\p{Script=Han}/u
const namespaces = ['shell', 'overview', 'holdings', 'intel', 'settings'] as const

function compare(en: unknown, zh: unknown, path: string) {
  if (typeof en === 'string' && typeof zh === 'string') {
    expect(en.trim(), path).not.toBe('')
    expect(zh.trim(), path).not.toBe('')
    expect(en, path).not.toMatch(han)
    const slots = (text: string) => (text.match(/\{\{[^{}]+\}\}/g) ?? []).sort()
    expect(slots(en), path).toEqual(slots(zh))
    return
  }
  if (!en || !zh || typeof en !== 'object' || typeof zh !== 'object') throw new Error(path)
  expect(Object.keys(en).length, path).toBeGreaterThan(0)
  expect(Object.keys(en).sort(), path).toEqual(Object.keys(zh).sort())
  for (const [key, child] of Object.entries(en)) {
    compare(child, (zh as Record<string, unknown>)[key], path + '.' + key)
  }
}

describe('M2 renderer source and resources', () => {
  it.each(targets)('keeps JSX, attributes and string literals in %s free of hardcoded Han text', (name) => {
    const path = new URL('../../src/renderer/' + name, import.meta.url)
    const source = readFileSync(path, 'utf8')
    // Audit entire files, including JSX expressions and accessibility labels. No line exemptions.
    const decoded = source.replace(/\\u\{([\da-f]+)\}|\\u([\da-f]{4})|&#x([\da-f]+);|&#(\d+);/gi,
      (_, wide, narrow, hex, decimal) =>
        String.fromCodePoint(decimal ? Number(decimal) : parseInt(wide || narrow || hex, 16)))
    expect(decoded.split('\n').flatMap((line, i) => han.test(line) ? [i + 1] : []), name).toEqual([])
    const ns = source.match(/useTranslation\('([^']+)'/)?.[1] ?? 'shell'
    for (const [, key] of source.matchAll(/\bt\('([^']+)'(?=[,)])/g)) {
      const lookup = key.includes(':') ? key.replace(':', '.') : ns + '.' + key
      expect(resources.en, name).toHaveProperty(lookup, expect.any(String))
    }
  })

  it.each(namespaces)('registers matching and nonempty %s messages', (ns) => {
    compare(resources.en[ns], resources['zh-CN'][ns], ns)
  })
})

const props: ViewSlotProps = { viewScope: 'net_worth', displayCurrency: 'CNY', groupScopeKey: 'ALL' }
const initial = useAppStore.getInitialState()
const original = { ...initial }

function language(locale: AppLocale) {
  // Zustand uses getInitialState during server rendering. Restore the snapshot after each test.
  initial.localeState = { preference: locale, resolvedLocale: locale, systemLocale: 'en' }
  setRendererLocale(locale)
}

function english(element: ReactElement, phrases: string[], nativeOption = false) {
  const html = renderToStaticMarkup(element)
  const native = resources['zh-CN'].common.zhCN
  const checked = nativeOption
    ? html.replace(/<option\b[^>]*value="zh-CN"[^>]*>([^<]+)<\/option>/, (_, label) => {
        expect(label).toBe(native)
        return ''
      })
    : html
  expect(checked).not.toMatch(han)
  expect(checked).not.toMatch(/\{\{[^}]+\}\}/)
  for (const phrase of phrases) expect(html).toContain(phrase)
  return html
}

describe('M2 English renderer', () => {
  beforeEach(() => {
    language('en')
    initial.bootstrapped = true
  })

  afterEach(() => {
    Object.assign(initial, original)
    setRendererLocale(original.localeState.resolvedLocale)
    vi.restoreAllMocks()
  })

  it('localizes navigation, the empty ledger, lock screen and recovery page', () => {
    english(createElement(App), ['Holdings &amp; Risk', 'Market Intelligence', 'Try Demo Ledger'])
    initial.security = { ...original.security, isLocked: true, isLockEnabled: true, lockConfigState: 'active' }
    english(createElement(App), ['Gildstep is locked', 'Unlock Workspace'])
    initial.security = original.security
    initial.dbHealth = {
      profile: 'demo', dbPath: 'demo.db', engineKind: 'node:sqlite', state: 'file_locked',
      quarantineDir: null, writeGate: 'frozen_readonly', errorCode: null, message: null,
      detectedSchemaVersion: null, expectedSchemaVersion: 6
    }
    english(createElement(App), ['The ledger file is in use', 'Choose Backup and Restore'])
  })

  it('renders all language choices and keeps language changes separate from explicit demo resets', async () => {
    const html = english(createElement(SettingsView, props), [
      'Follow System', 'English', 'Reset Demo Ledger in Current Language', 'Backup Health'
    ], true)
    expect(html).toContain(resources['zh-CN'].common.zhCN)
    expect(html).toMatch(/<option(?=[^>]*value="en")(?=[^>]*selected="")[^>]*>/)
    const api = {
      setLocale: vi.fn(async () => ({ ok: true, data: initial.localeState })),
      resetDemoProfile: vi.fn(async () => ({ ok: false, error: 'IO_ERROR', message: 'Demo unavailable' })),
      switchProfile: vi.fn()
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    expect(await store.getState().setLocale('en')).toBe(true)
    expect(api.resetDemoProfile).not.toHaveBeenCalled()
    expect(api.setLocale).toHaveBeenCalledWith('en')
    await store.getState().resetDemoProfile()
    expect(api.resetDemoProfile).toHaveBeenCalledOnce()
    expect(api.switchProfile).not.toHaveBeenCalled()
    expect(store.getState().toasts.at(-1)?.title).toBe('Could not reset the demo ledger')
    language('zh-CN')
    const zh = renderToStaticMarkup(createElement(SettingsView, props))
    expect(zh).toContain(resources['zh-CN'].settings.system)
    expect(zh).toContain(resources['zh-CN'].settings.data.reset)
  })

  it('discards previously formatted risk text, including late IPC responses, when changing language', async () => {
    const cached = computePortfolioRiskExposure({
      scope: 'net_worth', groupScopeKey: 'ALL', baseCurrency: 'CNY',
      asOfDate: '2026-12-11', positions: [], missingFxCount: 1
    }, 'zh-CN')
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    const api = {
      getRiskExposure: async () => {
        await pending
        return { ok: true, data: cached }
      },
      setLocale: async () => ({ ok: true, data: initial.localeState })
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    store.setState({ riskExposure: cached })
    const lateRead = store.getState().loadRiskExposure()
    expect(await store.getState().setLocale('en')).toBe(true)
    expect(store.getState().riskExposure).toBe(null)
    finish()
    await lateRead
    expect(store.getState().riskExposure).toBe(null)
  })

  it('renders the nonempty overview and holdings with six engine risk flags and old demo labels', () => {
    initial.activeProfile = 'demo'
    initial.accounts = [{
      id: 'bank', name: resources['zh-CN'].demo.accountCmb, institution: 'CMB',
      accountType: 'bank', defaultCurrency: 'CNY', isLiquidCash: true,
      includeInInvestment: true, groupId: 'core', notes: null, archived: false
    }]
    initial.riskExposure = computePortfolioRiskExposure({
      scope: 'net_worth', groupScopeKey: 'ALL', baseCurrency: 'CNY',
      asOfDate: '2026-12-11', positions: [], missingFxCount: 1
    }, 'en')
    expect(initial.riskExposure.flags).toHaveLength(6)
    english(createElement(OverviewView, props), [
      'Personal Net Worth', 'Cash Available to Invest', '6 Portfolio Risk Checks',
      'Annualized Return (XIRR)', 'Time-Weighted Return (TWR)', 'Return Waterfall'
    ])
    english(createElement(HoldingsView, props), [
      'Positions (0)', 'Multi-Currency Cash &amp; Reconciliation', 'Month-End Reconciliation Lock',
      'Fund Look-Through', 'Quote and FX quality', 'Single-holding concentration', resources.en.demo.accountCmb
    ])
    expect(initial.accounts[0].name).toBe(resources['zh-CN'].demo.accountCmb)
    expect(ledgerTextFor('en', false)(initial.accounts[0].name)).toBe(initial.accounts[0].name)
    expect(formatMoney(12345, 'USD')).toBe('USD 123.45')
    expect(formatMoney(-12345, 'HKD')).toBe('-HKD 123.45')
    expect(formatMoney(12345, 'CNY', { showSign: true })).toBe('+CNY 123.45')
  })

  it('renders agent controls and the history and outcome sections without leaking translated keys', () => {
    english(createElement(MarketIntelView, props), ['Market Intelligence', 'Local Agent Decision Workbench'])
    english(
      createElement(AgentDecisionWorkbench, {
        configLoadedOverride: true,
        initialComposerOpen: true,
        initialEngineConfigOpen: true
      }),
      [
        'Detect CLIs', 'Strategy lens', 'Full context', 'Ratio-only redacted',
        'Run local analysis', 'Report history (0)', 'Refresh 3/7/30-day outcomes'
      ]
    )
    initial.activeProfile = 'demo'
    const seed = resources['zh-CN'].demo
    const report: ResearchArtifactRecord = {
      id: 'sample', profile: 'demo', provider: 'manual_paste', modelLabel: null,
      strategyLens: 'rebalance_value', scope: 'investment', groupScopeKey: 'ALL',
      privacyMode: 'full_amounts', asOfDate: '2026-12-11',
      title: seed.researchTitle, summary: seed.researchSummary,
      payload: {
        schemaVersion: 1, title: seed.researchTitle, summary: seed.researchSummary,
        marketRegime: seed.researchRegime, portfolioDiagnosis: [seed.researchDiagnosis],
        actionPlan: [seed.researchAction], riskWarnings: [seed.researchRisk],
        signals: [], disclaimer: seed.researchDisclaimer
      },
      rawResponseText: null, promptHash: 'sample', signalCount: 0, createdAt: '2026-12-11T10:00:00Z'
    }
    english(createElement(AgentDecisionWorkbench, { configLoadedOverride: true, reportsOverride: [report] }), [
      'Report history (1)', resources.en.demo.researchTitle, resources.en.demo.researchRegime
    ])
  })

  it('recomputes watchlist change text for a cached result in the previous language', () => {
    const watchlist: WatchlistItemRecord[] = [{
      id: 'sample', instrumentId: null, market: 'US', symbol: 'ABC', name: 'Sample',
      currency: 'USD', priceUnit: 'share', assetClass: 'equity_us', triggerStatus: 'watching',
      latestPriceScaled: 11_000_000, targetBuyPriceScaled: 10_000_000, latestQuoteAt: null,
      drawdownFromHighBps: null, high52wPriceScaled: null, thesisNote: null, strategyTag: null,
      alertRuleId: null, createdAt: '2026-12-11', updatedAt: '2026-12-11'
    }]
    initial.watchlistItems = watchlist
    initial.watchlistNextActions = computeWatchlistNextActions({ watchlist }, 'zh-CN')
    expect(initial.watchlistNextActions[0].changeLabel).toMatch(han)
    english(createElement(WatchlistPanel), ['Change · Status · Next', '10.00% above target'])
  })
})
