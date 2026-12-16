import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  THEME_PALETTE_DEFINITIONS,
  loadStoredSidebarCollapsed
} from '../../src/renderer/stores/slices/sharedTypes'
import { useAppStore } from '../../src/renderer/stores/useAppStore'
import { TitleBar } from '../../src/renderer/components/layout/TitleBar'
import { WorkspaceContextHeader } from '../../src/renderer/components/layout/WorkspaceContextHeader'
import { Sidebar } from '../../src/renderer/components/layout/Sidebar'
import {
  OnboardingWizard,
  detectSystemValuationTimezone
} from '../../src/renderer/components/onboarding/OnboardingWizard'
import { TransactionModal } from '../../src/renderer/components/modals/TransactionModal'
import { AccountModal } from '../../src/renderer/components/modals/AccountModal'
import { HoldingsView } from '../../src/renderer/views/HoldingsView'
import { OverviewView } from '../../src/renderer/views/OverviewView'
import { SettingsView } from '../../src/renderer/views/SettingsView'

const originalInitial = { ...useAppStore.getInitialState() }

function resetStore(overrides?: Partial<ReturnType<typeof useAppStore.getState>>) {
  const nextState = {
    ...originalInitial,
    bootstrapped: true,
    activeProfile: 'real' as const,
    activeView: 'overview' as const,
    uiExperienceMode: 'simple' as const,
    sidebarCollapsed: false,
    themePalette: 'pine-champagne' as const,
    densityMode: 'comfortable' as const,
    displayCurrency: 'CNY' as const,
    viewScope: 'net_worth' as const,
    groupScopeKey: '__all__',
    security: {
      isLockEnabled: false,
      isLocked: false,
      lockConfigState: 'disabled' as const,
      privacyBlur: false,
      failedAttempts: 0,
      lockedUntilIso: null,
      sessionEpoch: 1
    },
    localeState: {
      preference: 'zh-CN' as const,
      resolvedLocale: 'zh-CN' as const,
      systemLocale: 'zh-CN' as const
    },
    accounts: [],
    assets: [],
    positions: [],
    groups: [
      {
        id: 'grp-1',
        name: '核心组合',
        scope: 'investment' as const,
        color: '#D6B872',
        isDefault: true,
        sortOrder: 0
      }
    ],
    ...overrides
  }
  Object.assign(useAppStore.getInitialState(), nextState)
  useAppStore.setState(nextState, true)
}

describe('Wave A+B Desktop Renderer UX, Themes, Density, Onboarding & P0-14', () => {
  beforeEach(() => {
    resetStore()
  })

  afterEach(() => {
    Object.assign(useAppStore.getInitialState(), originalInitial)
    useAppStore.setState(originalInitial, true)
  })

  it('B01 & B02: Sidebar defaults expanded, TitleBar is slim 5-item shell, WorkspaceContextHeader separates honest storage from live quote status', () => {
    expect(loadStoredSidebarCollapsed()).toBe(false)
    const sidebarHtml = renderToStaticMarkup(React.createElement(Sidebar))
    expect(sidebarHtml).toContain('data-collapsed="false"')

    const titleHtml = renderToStaticMarkup(React.createElement(TitleBar))
    expect(titleHtml).toContain('data-testid="titlebar-search-btn"')
    expect(titleHtml).toContain('data-testid="titlebar-privacy-btn"')
    expect(titleHtml).toContain('data-testid="titlebar-record-btn"')
    expect(titleHtml).not.toContain('data-testid="workspace-scope-select"')

    resetStore({
      lastQuoteRefresh: {
        refreshedAt: '2026-12-16T06:36:00.000Z',
        updatedCount: 3,
        failedCount: 0,
        fxUpdatedCount: 2,
        offlineMode: false,
        proxyMode: 'system',
        errors: []
      }
    })
    const headerHtml = renderToStaticMarkup(React.createElement(WorkspaceContextHeader))
    expect(headerHtml).toContain('data-testid="titlebar-sync-badge"')
    expect(headerHtml).toContain('data-testid="workspace-quote-status"')
    expect(headerHtml).toContain('data-testid="workspace-scope-select"')
    expect(headerHtml).toContain('data-testid="workspace-currency-select"')
    expect(headerHtml).not.toContain('仅本机离线')
  })

  it('B03, B04 & C15: SettingsView exposes all 5 curated themes, Comfortable/Compact density, online search/QDII/poll controls, and Overview module order', () => {
    expect(THEME_PALETTE_DEFINITIONS.map((p) => p.id)).toEqual([
      'pine-champagne',
      'ivory-daylight',
      'mist-slate',
      'warm-espresso',
      'berry-plum'
    ])
    const html = renderToStaticMarkup(
      React.createElement(SettingsView, {
        viewScope: 'net_worth',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    for (const pal of THEME_PALETTE_DEFINITIONS) {
      expect(html).toContain(`data-testid="theme-palette-card-${pal.id}"`)
    }
    expect(html).toContain('data-testid="density-mode-comfortable"')
    expect(html).toContain('data-testid="density-mode-compact"')
    expect(html).toContain('data-testid="toggle-online-symbol-search"')
    expect(html).toContain('data-testid="toggle-qdii-reference-estimate"')
    expect(html).toContain('data-testid="poll-interval-30s"')
    expect(html).toContain('data-testid="settings-overview-modules"')
  })

  it('A04 & B06: Onboarding defaults zh-CN timezone to Asia/Shanghai; Overview renders calm zero-account & zero-holdings states without AI wall', () => {
    expect(detectSystemValuationTimezone('zh-CN')).toBe('Asia/Shanghai')
    const onbHtml = renderToStaticMarkup(
      React.createElement(OnboardingWizard, { forceOpen: true, initialStep: 2 })
    )
    expect(onbHtml).toContain('Asia/Shanghai')

    const zeroAccHtml = renderToStaticMarkup(
      React.createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    expect(zeroAccHtml).toContain('data-testid="onboarding-add-holding-btn"')
    expect(zeroAccHtml).not.toContain('data-testid="onboarding-ai-record-btn"')

    resetStore({
      overview: {
        totalAssetsBaseMinor: 0,
        baseCurrency: 'CNY'
      } as unknown as ReturnType<typeof useAppStore.getState>['overview'],
      accounts: [
        {
          id: 'acc-1',
          name: 'Primary',
          institution: 'Huatai',
          accountType: 'broker',
          defaultCurrency: 'CNY',
          defaultTrackingMode: 'transactions_full',
          isLiquidCash: true,
          includeInInvestment: true,
          groupId: 'grp-1',
          notes: null,
          archived: false
        }
      ]
    })
    const zeroHoldingsHtml = renderToStaticMarkup(
      React.createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    expect(zeroHoldingsHtml).toContain('data-testid="empty-holdings-progressive-state"')
  })

  it('A05, A07, P0-05 & P0-09: TransactionModal offers first-class OPENING_POSITION & CALIBRATE_SHARES + SymbolSearchCombobox; AccountModal supports Edit & Archive', () => {
    const txHtml = renderToStaticMarkup(
      React.createElement(TransactionModal, { open: true, initialMode: 'OPENING_POSITION' })
    )
    expect(txHtml).toContain('data-testid="trade-quick-mode-OPENING_POSITION"')
    expect(txHtml).toContain('data-testid="trade-quick-mode-CALIBRATE_SHARES"')
    expect(txHtml).toContain('data-testid="symbol-search-combobox"')

    const editAccHtml = renderToStaticMarkup(
      React.createElement(AccountModal, {
        open: true,
        onClose: () => {},
        editingAccount: {
          id: 'acc-edit',
          name: '招商证券',
          institution: 'CMS',
          accountType: 'broker',
          defaultCurrency: 'CNY',
          defaultTrackingMode: 'transactions_full',
          isLiquidCash: true,
          includeInInvestment: true,
          groupId: 'grp-1',
          notes: null,
          archived: false
        }
      })
    )
    expect(editAccHtml).toContain('data-testid="account-toggle-archive-btn"')
  })

  it('P0-14 & B16: HoldingsView displays — (zero phantom loss) and valuation coverage for unpriced positions and hides Pro broker/risk/reconciliation clutter in simple mode', () => {
    resetStore({
      uiExperienceMode: 'simple',
      accounts: [
        {
          id: 'acc-1',
          name: 'Broker',
          institution: 'Huatai',
          accountType: 'broker',
          defaultCurrency: 'CNY',
          defaultTrackingMode: 'transactions_full',
          isLiquidCash: true,
          includeInInvestment: true,
          groupId: 'grp-1',
          notes: null,
          archived: false
        }
      ],
      positions: [
        {
          assetId: 'ast-1',
          asset: {
            id: 'ast-1',
            symbol: '600519',
            name: '贵州茅台',
            market: 'CN_A',
            assetClass: 'equity_cn',
            currency: 'CNY',
            priceUnit: 'share',
            quoteMode: 'auto',
            trackingMode: 'ledger',
            lotSizeScaled: 100_000_000_00,
            allowFractional: false,
            defaultFeeBps: 3,
            includeInInvestment: true,
            accountId: 'acc-1',
            archived: false
          },
          quantityScaled: 100_000_000_00,
          avgCostUnitPriceScaled: 12_340_000,
          totalCostMinor: 123_400,
          totalCostBaseMinor: 123_400,
          marketPriceScaled: null,
          marketValueMinor: null,
          marketValueBaseMinor: null,
          unrealizedPnlBaseMinor: -123_400,
          realizedPnlBaseMinor: 0,
          totalNetPnlBaseMinor: -123_400,
          returnRatio: -1,
          weightRatio: null,
          missingPrice: true,
          missingFx: false,
          isManualOverride: false
        } as unknown as ReturnType<typeof useAppStore.getState>['positions'][number]
      ]
    })

    const html = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        viewScope: 'net_worth',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY',
        initialTab: 'positions'
      })
    )
    expect(html).toContain('data-testid="holding-unpriced-pnl-600519"')
    expect(html).toContain('data-testid="holdings-valuation-coverage"')
    expect(html).not.toContain('-¥1,234.00')
    expect(html).not.toContain('data-testid="holdings-broker-live-tab"')
  })
})
