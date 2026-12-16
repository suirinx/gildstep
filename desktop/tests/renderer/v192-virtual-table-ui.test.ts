import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  AccountRecord,
  ComputedPosition,
  LedgerActivityItem,
  SecurityStatus
} from '../../src/shared/types/domain'
import { FX_SCALE, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import {
  DEFAULT_VIRTUAL_OVERSCAN,
  DEFAULT_VIRTUAL_THRESHOLD,
  computeVirtualWindow,
  useVirtualRows
} from '../../src/renderer/hooks/useVirtualRows'
import { useAppStore } from '../../src/renderer/stores/useAppStore'
import { ActivitiesExplorerPanel } from '../../src/renderer/components/v19/ActivitiesExplorerPanel'
import { HoldingsView } from '../../src/renderer/views/HoldingsView'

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

function applyStoreState(
  patch: Partial<ReturnType<typeof useAppStore.getInitialState>>
): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

function makeAccount(): AccountRecord {
  return {
    id: 'acc-ibkr',
    name: 'Private Vault 8362517',
    institution: 'IBKR',
    accountType: 'broker',
    defaultCurrency: 'USD',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: 'grp-core',
    notes: null,
    archived: false
  }
}

function makeActivities(count: number): LedgerActivityItem[] {
  return Array.from({ length: count }, (_, idx) => ({
    eventId: `evt-v192-${idx}`,
    eventType: 'BUY',
    eventDate: '2026-12-10',
    seqInDay: idx + 1,
    accountId: 'acc-ibkr',
    accountName: 'Private Vault 8362517',
    assetId: `ast-${idx}`,
    symbol: `SYM${idx}`,
    assetName: `Equity ${idx}`,
    market: 'US',
    quantityDeltaScaled: toScaledQty(10),
    unitPriceScaled: toScaledPrice(100),
    grossAmountMinor: 100_000,
    feeMinor: 100,
    taxMinor: 0,
    netCashDeltaMinor: -100_100,
    baseAmountMinor: 100_000,
    currency: 'USD',
    source: 'manual',
    note: `Canary note ${idx} 8362517`,
    tags: ['core'],
    reversesEventId: null,
    isReversed: false,
    canReverse: true,
    createdAt: '2026-12-10T10:00:00Z'
  }))
}

function makePositions(count: number): ComputedPosition[] {
  return Array.from({ length: count }, (_, idx) => ({
    assetId: `ast-pos-${idx}`,
    accountId: 'acc-ibkr',
    effectiveGroupId: 'grp-core',
    includeInInvestment: true,
    asset: {
      id: `ast-pos-${idx}`,
      symbol: `POS${idx}`,
      name: `Position ${idx}`,
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      minTradeMinor: 0,
      defaultFeeBps: 5,
      includeInInvestment: true,
      accountId: 'acc-ibkr',
      groupId: 'grp-core',
      metadataJson: null,
      archived: false
    },
    quantityScaled: toScaledQty(25),
    pendingBuyAmountMinor: 0,
    avgCostUnitPriceScaled: toScaledPrice(100),
    costBasisMinor: 250_000,
    costBasisBaseMinor: 250_000,
    marketPriceScaled: toScaledPrice(120),
    priceSource: 'live',
    priceUnit: 'share',
    quoteAt: '2026-12-10T16:00:00Z',
    navDate: null,
    isManualOverride: false,
    marketValueMinor: 300_000,
    marketValueBaseMinor: 300_000,
    fxRateToBaseMicros: FX_SCALE,
    missingPrice: false,
    missingFx: false,
    pricePnlBaseMinor: 50_000,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    interestBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    realizedPnlBaseMinor: 0,
    unrealizedPnlBaseMinor: 50_000,
    totalNetPnlBaseMinor: 50_000,
    returnRatio: 0.2
  }))
}

afterEach(() => {
  applyStoreState({ ...originalStoreInitial })
  setRendererLocale('en')
})

describe('Gildstep v1.9.2 Virtual Table Renderer Integration & SSR Determinism', () => {
  it('re-exports computeVirtualWindow and useVirtualRows cleanly from renderer hook', () => {
    expect(DEFAULT_VIRTUAL_OVERSCAN).toBe(10)
    expect(DEFAULT_VIRTUAL_THRESHOLD).toBe(60)
    expect(typeof useVirtualRows).toBe('function')
    const win = computeVirtualWindow({
      itemCount: 5000,
      rowHeight: 56,
      scrollTop: 56_000,
      viewportHeight: 560
    })
    expect(win.isVirtualized).toBe(true)
    expect(win.startIndex).toBe(990)
    expect(win.endIndex).toBe(1020)
  })

  it('ActivitiesExplorerPanel renders all 120 rows deterministically in SSR and respects privacy blur', () => {
    setRendererLocale('en')
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      security: { ...UNLOCKED_SEC, privacyBlur: false },
      accounts: [makeAccount()],
      ledgerActivities: {
        items: makeActivities(120),
        totalCount: 120,
        allTags: ['core'],
        limit: 120,
        offset: 0
      }
    })

    const html = renderToStaticMarkup(React.createElement(ActivitiesExplorerPanel))
    expect(html).toContain('data-virtualized="false"')
    expect(html).not.toContain('data-virtual-spacer="top"')
    expect(html).toContain('data-testid="activity-row-evt-v192-0"')
    expect(html).toContain('data-testid="activity-row-evt-v192-119"')
    expect(html).toContain('max-h-[68vh] overflow-auto')

    applyStoreState({ security: { ...UNLOCKED_SEC, privacyBlur: true } })
    const maskedHtml = renderToStaticMarkup(React.createElement(ActivitiesExplorerPanel))
    expect(maskedHtml).not.toContain('8362517')
  })

  it('HoldingsView renders all 120 positions deterministically in SSR and preserves all tabs & Split action', () => {
    setRendererLocale('en')
    applyStoreState({
      uiExperienceMode: 'pro',
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      security: { ...UNLOCKED_SEC, privacyBlur: false },
      accounts: [makeAccount()],
      positions: makePositions(120)
    })

    const html = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        viewScope: 'net_worth',
        groupScopeKey: 'ALL',
        displayCurrency: 'USD',
        initialTab: 'positions'
      })
    )
    expect(html).toContain('data-virtualized="false"')
    expect(html).not.toContain('data-virtual-spacer="top"')
    expect(html).toContain('data-testid="holdings-insights-tab"')
    expect(html).toContain('data-testid="holdings-activities-tab"')
    expect(html).toContain('data-testid="holdings-broker-live-tab"')
    expect(html).toContain('data-testid="holding-split-btn-POS0"')
    expect(html).toContain('data-testid="holding-split-btn-POS119"')
    expect(html).toContain('max-h-[68vh] overflow-auto')
  })
})
