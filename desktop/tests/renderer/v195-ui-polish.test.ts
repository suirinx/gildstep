import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ALL_GROUP_SCOPE_KEY,
  DEFAULT_APP_SETTINGS,
  type AccountRecord,
  type ComputedPosition,
  type CustomCsvMappingProfile,
  type HealthCenterSummary,
  type LanSyncStatus,
  type MobileDraftInboxScanResult,
  type PortfolioGroupRecord,
  type PortfolioSummary,
  type ScanUnmatchedTransfersResult,
  type SecurityStatus,
  type SyncMirrorStatusResult,
  type TimeMachineHoldingsResult,
  type TwrPoint
} from '../../src/shared/types/domain'
import { FX_SCALE, toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { generateQrMatrix } from '../../src/shared/engine/qrMatrix'
import { setRendererLocale } from '../../src/renderer/i18n'
import { useAppStore } from '../../src/renderer/stores/useAppStore'
import {
  OnboardingWizard,
  shouldShowOnboardingWizard
} from '../../src/renderer/components/onboarding/OnboardingWizard'
import { AccountModal } from '../../src/renderer/components/modals/AccountModal'
import { HoldingsView } from '../../src/renderer/views/HoldingsView'
import { TransferReviewModal } from '../../src/renderer/components/v195/TransferReviewModal'
import { ActivitiesExplorerPanel } from '../../src/renderer/components/v19/ActivitiesExplorerPanel'
import {
  TransactionModal,
  computeDividendThreeWay
} from '../../src/renderer/components/modals/TransactionModal'
import {
  looksLikeDelimitedCsvText,
  parsePastedCsvToNlDrafts
} from '../../src/renderer/components/v195/copilotCsvPaste'
import { AiCopilotDrawer } from '../../src/renderer/components/layout/AiCopilotDrawer'
import { HealthCenterModal } from '../../src/renderer/components/v195/HealthCenterModal'
import { StatusBar } from '../../src/renderer/components/layout/StatusBar'
import { OverviewView, sliceTwrPointsForPeriod } from '../../src/renderer/views/OverviewView'
import { SettingsView } from '../../src/renderer/views/SettingsView'
import { CsvImportModal } from '../../src/renderer/components/modals/CsvImportModal'
import { MobileSyncCompanionSection } from '../../src/renderer/components/v192/MobileSyncCompanionSection'

const originalStoreInitial = { ...useAppStore.getInitialState() }
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /\p{Extended_Pictographic}/u
const UNRESOLVED_SLOT_RE = /\{\{[^}]*\}\}/
const CANARY = '8362517'
const CANARY_FMT = '83,625.17'

const UNLOCKED_SEC: SecurityStatus = {
  lockConfigState: 'active',
  isLockEnabled: true,
  isLocked: false,
  privacyBlur: false,
  sessionEpoch: 3,
  failedAttempts: 0,
  lockedUntilIso: null
}

function applyStoreState(
  patch: Partial<ReturnType<typeof useAppStore.getInitialState>>
): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

function setLocale(locale: 'zh-CN' | 'en'): void {
  applyStoreState({
    localeState: { preference: locale, resolvedLocale: locale, systemLocale: locale }
  })
  setRendererLocale(locale)
}

function makeGroups(withCanary = false): PortfolioGroupRecord[] {
  return [
    {
      id: 'grp-1',
      name: withCanary ? 'Family Vault 8362517' : 'Core Portfolio',
      scope: 'investment',
      color: '#D4B66A',
      isDefault: true,
      sortOrder: 0
    }
  ]
}

function makeAccounts(withCanary = false): AccountRecord[] {
  return [
    {
      id: 'acc-1',
      name: withCanary ? 'Private Broker 8362517' : 'Core Broker',
      institution: withCanary ? 'Bank-8362517' : 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-1',
      notes: null,
      archived: false
    },
    {
      id: 'acc-2',
      name: withCanary ? 'Savings Vault 8362517' : 'Cash Savings',
      institution: 'CMB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-1',
      notes: null,
      archived: false
    }
  ]
}

function makePositions(withCanary = false): ComputedPosition[] {
  return [
    {
      assetId: 'ast-aapl',
      accountId: 'acc-1',
      effectiveGroupId: 'grp-1',
      includeInInvestment: true,
      asset: {
        id: 'ast-aapl',
        symbol: 'AAPL',
        name: 'Apple Inc.',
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
        accountId: 'acc-1',
        groupId: 'grp-1',
        metadataJson: null,
        archived: false
      },
      quantityScaled: toScaledQty(100),
      pendingBuyAmountMinor: 0,
      avgCostUnitPriceScaled: toScaledPrice(185),
      costBasisMinor: 1_850_000,
      costBasisBaseMinor: 1_850_000,
      marketPriceScaled: toScaledPrice(210),
      priceSource: 'yahoo',
      priceUnit: 'share',
      quoteAt: '2026-12-14',
      navDate: null,
      isManualOverride: false,
      marketValueMinor: withCanary ? 8_362_517 : 2_100_000,
      marketValueBaseMinor: withCanary ? 8_362_517 : 2_100_000,
      fxRateToBaseMicros: FX_SCALE,
      missingPrice: false,
      missingFx: false,
      pricePnlBaseMinor: withCanary ? 836_251 : 250_000,
      fxPnlBaseMinor: 0,
      dividendBaseMinor: 0,
      interestBaseMinor: 0,
      uncapitalizedFeeBaseMinor: 0,
      realizedPnlBaseMinor: 0,
      unrealizedPnlBaseMinor: withCanary ? 836_251 : 250_000,
      totalNetPnlBaseMinor: withCanary ? 836_251 : 250_000,
      returnRatio: 0.1351
    },
    {
      assetId: 'ast-510300',
      accountId: 'acc-2',
      effectiveGroupId: 'grp-1',
      includeInInvestment: true,
      asset: {
        id: 'ast-510300',
        symbol: '510300',
        name: 'CSI 300 ETF',
        market: 'CN_ETF',
        assetClass: 'etf',
        currency: 'CNY',
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        lotSizeScaled: toScaledQty(100),
        allowFractional: false,
        minTradeMinor: 0,
        defaultFeeBps: 3,
        includeInInvestment: true,
        accountId: 'acc-2',
        groupId: 'grp-1',
        metadataJson: null,
        archived: false
      },
      quantityScaled: toScaledQty(10000),
      pendingBuyAmountMinor: 0,
      avgCostUnitPriceScaled: toScaledPrice(4.0),
      costBasisMinor: 4_000_000,
      costBasisBaseMinor: 4_000_000,
      marketPriceScaled: toScaledPrice(4.5),
      priceSource: 'eastmoney_push2',
      priceUnit: 'share',
      quoteAt: '2026-12-14',
      navDate: null,
      isManualOverride: false,
      marketValueMinor: 4_500_000,
      marketValueBaseMinor: 4_500_000,
      fxRateToBaseMicros: FX_SCALE,
      missingPrice: false,
      missingFx: false,
      pricePnlBaseMinor: 500_000,
      fxPnlBaseMinor: 0,
      dividendBaseMinor: 0,
      interestBaseMinor: 0,
      uncapitalizedFeeBaseMinor: 0,
      realizedPnlBaseMinor: 0,
      unrealizedPnlBaseMinor: 500_000,
      totalNetPnlBaseMinor: 500_000,
      returnRatio: 0.125
    }
  ]
}

function makeTimeMachineFixture(withCanary = false): TimeMachineHoldingsResult {
  return {
    asOfDate: '2026-06-30',
    scope: 'net_worth',
    groupScopeKey: ALL_GROUP_SCOPE_KEY,
    baseCurrency: 'CNY',
    totalMarketValueBaseMinor: withCanary ? 8_362_517 : 5_000_000,
    totalCostBasisBaseMinor: 4_200_000,
    totalCashBaseMinor: withCanary ? 8_362_517 : 1_200_000,
    totalNetWorthBaseMinor: withCanary ? 16_725_034 : 6_200_000,
    missingPriceCount: 1,
    missingFxCurrencies: [],
    holdings: [
      {
        assetId: 'ast-aapl',
        accountId: 'acc-1',
        accountName: withCanary ? 'Private Broker 8362517' : 'Core Broker',
        symbol: 'AAPL',
        name: 'Apple Inc.',
        market: 'US',
        assetClass: 'equity_us',
        currency: 'USD',
        quantityScaled: toScaledQty(80),
        avgCostUnitPriceScaled: toScaledPrice(175),
        costBasisMinor: 1_400_000,
        costBasisBaseMinor: 1_400_000,
        marketPriceScaled: null,
        priceSource: null,
        priceDate: null,
        marketValueMinor: null,
        marketValueBaseMinor: null,
        unrealizedPnlBaseMinor: null,
        returnRatioBps: null,
        weightBps: null,
        missingPrice: true,
        missingFx: false
      },
      {
        assetId: 'ast-510300',
        accountId: 'acc-2',
        accountName: withCanary ? 'Savings Vault 8362517' : 'Cash Savings',
        symbol: '510300',
        name: 'CSI 300 ETF',
        market: 'CN_ETF',
        assetClass: 'etf',
        currency: 'CNY',
        quantityScaled: toScaledQty(10000),
        avgCostUnitPriceScaled: toScaledPrice(3.8),
        costBasisMinor: 3_800_000,
        costBasisBaseMinor: 3_800_000,
        marketPriceScaled: toScaledPrice(4.2),
        priceSource: 'ohlcv',
        priceDate: '2026-06-30',
        marketValueMinor: withCanary ? 8_362_517 : 4_200_000,
        marketValueBaseMinor: withCanary ? 8_362_517 : 4_200_000,
        unrealizedPnlBaseMinor: withCanary ? 8_362_517 : 400_000,
        returnRatioBps: 1053,
        weightBps: 10000,
        missingPrice: false,
        missingFx: false
      }
    ]
  }
}

function makeUnmatchedTransfers(withCanary = false): ScanUnmatchedTransfersResult {
  return {
    scannedAt: '2026-12-15T12:00:00Z',
    totalCandidateEvents: 4,
    pairs: [
      {
        pairId: 'pair-001',
        outflowLeg: {
          eventId: 'ev-out-1',
          eventType: 'WITHDRAW',
          eventDate: '2026-12-10',
          accountId: 'acc-2',
          accountName: withCanary ? 'Savings Vault 8362517' : 'Cash Savings',
          currency: 'CNY',
          amountMinor: withCanary ? 8_362_517 : 5_000_000,
          note: withCanary ? 'Wire transfer 8362517' : 'Bank transfer to broker'
        },
        inflowLeg: {
          eventId: 'ev-in-1',
          eventType: 'DEPOSIT',
          eventDate: '2026-12-11',
          accountId: 'acc-1',
          accountName: withCanary ? 'Private Broker 8362517' : 'Core Broker',
          currency: 'CNY',
          amountMinor: withCanary ? 8_362_517 : 5_000_000,
          note: null
        },
        currency: 'CNY',
        amountMinor: withCanary ? 8_362_517 : 5_000_000,
        dayGap: 1,
        confidenceScore: 95,
        warnings: []
      }
    ]
  }
}

function makeHealthCenter(withCanary = false): HealthCenterSummary {
  return {
    generatedAt: '2026-12-15T12:00:00Z',
    totalActiveCount: 3,
    criticalCount: 1,
    warnCount: 2,
    infoCount: 0,
    dismissedCount: 1,
    countsByCategory: {
      prices: 1,
      fx: 0,
      transfers: 1,
      accounts: 1,
      xray: 0
    },
    issues: [
      {
        id: 'prices:missing:ast-aapl',
        category: 'prices',
        severity: 'critical',
        titleKey: 'healthCenter.issue.missingPrice.title',
        messageKey: 'healthCenter.issue.missingPrice.message',
        params: { symbol: 'AAPL', name: 'Apple Inc.', market: 'US' },
        fixAction: { type: 'refresh_quotes', targetView: 'holdings', targetId: 'ast-aapl' },
        dismissed: false
      },
      {
        id: 'transfers:unmatched:pair-001',
        category: 'transfers',
        severity: 'warn',
        titleKey: 'healthCenter.issue.unmatchedTransfer.title',
        messageKey: 'healthCenter.issue.unmatchedTransfer.message',
        params: {
          fromAccount: withCanary ? 'Savings Vault 8362517' : 'Cash Savings',
          toAccount: withCanary ? 'Private Broker 8362517' : 'Core Broker',
          currency: 'CNY',
          amountMinor: withCanary ? 8_362_517 : 5_000_000,
          confidenceScore: 95,
          dayGap: 1
        },
        fixAction: {
          type: 'open_transfer_review',
          targetView: 'holdings',
          targetTab: 'activities',
          targetId: 'pair-001'
        },
        dismissed: false
      },
      {
        id: 'accounts:negative_cash:acc-2:CNY',
        category: 'accounts',
        severity: 'warn',
        titleKey: 'healthCenter.issue.negativeCash.title',
        messageKey: 'healthCenter.issue.negativeCash.message',
        params: {
          accountName: withCanary ? 'Savings Vault 8362517' : 'Cash Savings',
          currency: 'CNY',
          balanceMinor: withCanary ? -8_362_517 : -125_000
        },
        fixAction: { type: 'open_accounts', targetView: 'holdings', targetId: 'acc-2' },
        dismissed: false
      },
      {
        id: 'xray:single_holding_concentration',
        category: 'xray',
        severity: 'warn',
        titleKey: 'healthCenter.issue.xray.single_holding_concentration.title',
        messageKey: 'healthCenter.issue.xray.single_holding_concentration.message',
        params: { metricDisplay: '48.2%' },
        fixAction: { type: 'open_xray', targetView: 'rebalance', targetTab: 'xray' },
        dismissed: true
      }
    ]
  }
}

function makeTwrSeries120d(): TwrPoint[] {
  const start = Date.parse('2026-08-15T00:00:00Z')
  return Array.from({ length: 120 }, (_, i) => {
    const d = new Date(start + i * 86_400_000)
    const iso = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
      d.getUTCDate()
    ).padStart(2, '0')}`
    return {
      snapshotDate: iso,
      totalAssetsBaseMinor: 40_000_000 + i * 25_000,
      netWorthBaseMinor: 39_000_000 + i * 25_000,
      bodExternalCashflowBaseMinor: 0,
      dailyReturn: 0.0006,
      navUnit: Number((1 + i * 0.0006).toFixed(4)),
      breakReason: null
    }
  })
}

function makeOverviewFixture(points: TwrPoint[]): PortfolioSummary {
  const last = points[points.length - 1]
  return {
    scope: 'net_worth',
    groupScopeKey: ALL_GROUP_SCOPE_KEY,
    baseCurrency: 'CNY',
    displayCurrency: 'CNY',
    displayFxRateMicros: FX_SCALE,
    displayFxMissing: false,
    missingFxCurrencies: [],
    asOf: last?.snapshotDate ?? '2026-12-12',
    totalAssetsBaseMinor: 42_000_000,
    totalLiabilitiesBaseMinor: 1_000_000,
    netWorthBaseMinor: 41_000_000,
    cashTotalBaseMinor: 8_000_000,
    cashFrozenBaseMinor: 500_000,
    cashAvailableBaseMinor: 7_500_000,
    creditCardDebtBaseMinor: 1_000_000,
    otherLiabilitiesBaseMinor: 0,
    dailyChangeBaseMinor: 120_000,
    dailyChangeRatio: 0.003,
    attribution: {
      pricePnlBaseMinor: 2_200_000,
      fxPnlBaseMinor: 100_000,
      dividendBaseMinor: 50_000,
      interestBaseMinor: 12_000,
      uncapitalizedFeeBaseMinor: 10_000,
      totalNetPnlBaseMinor: 2_352_000
    },
    xirr: { status: 'ok', rate: 0.124 },
    twr: {
      points,
      cumulativeTwr: 0.072,
      maxDrawdown: -0.015,
      hasBreaks: false
    },
    assetClassBreakdown: [],
    currencyExposure: []
  }
}

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial, true)
  setRendererLocale('en')
})

describe('Gildstep v1.9.5 Complete UI Craft & Wiring', () => {
  it('1. OnboardingWizard & AccountModal render real 3-way tracking mode cards cleanly without blocking E2E', () => {
    expect(
      shouldShowOnboardingWizard({
        bootstrapped: true,
        isLocked: false,
        dbHealthy: true,
        accountCount: 1,
        assetCount: 0,
        dismissed: false
      })
    ).toBe(false)

    setLocale('en')
    applyStoreState({
      activeProfile: 'real',
      bootstrapped: true,
      security: UNLOCKED_SEC,
      groups: makeGroups(false),
      accounts: []
    })

    const wizardHtml = renderToStaticMarkup(
      React.createElement(OnboardingWizard, { forceOpen: true, initialStep: 3 })
    )
    expect(wizardHtml).toContain('data-testid="tracking-mode-cards"')
    expect(wizardHtml).toContain('data-testid="tracking-mode-card-balance_only"')
    expect(wizardHtml).toContain('data-testid="tracking-mode-card-holdings_snapshot"')
    expect(wizardHtml).toContain('data-testid="tracking-mode-card-transactions_full"')
    expect(wizardHtml).not.toMatch(HAN_RE)
    expect(wizardHtml).not.toMatch(EMOJI_RE)
    expect(wizardHtml).not.toMatch(UNRESOLVED_SLOT_RE)

    const accountHtml = renderToStaticMarkup(
      React.createElement(AccountModal, { open: true, onClose: () => {} })
    )
    expect(accountHtml).toContain('data-testid="account-modal-form"')
    expect(accountHtml).toContain('data-testid="tracking-mode-cards"')
    expect(accountHtml).toContain('data-testid="tracking-mode-card-balance_only"')
    expect(accountHtml).toContain('data-testid="tracking-mode-card-holdings_snapshot"')
    expect(accountHtml).toContain('data-testid="tracking-mode-card-transactions_full"')
    expect(accountHtml).not.toMatch(HAN_RE)
    expect(accountHtml).not.toMatch(EMOJI_RE)
    expect(accountHtml).not.toMatch(UNRESOLVED_SLOT_RE)
  })

  it('2. HoldingsView supports Grouped by Asset Class collapsible view, Time Machine banner, and strict 8362517 privacy masking', () => {
    setLocale('en')
    applyStoreState({
      security: { ...UNLOCKED_SEC, privacyBlur: false },
      accounts: makeAccounts(true),
      positions: makePositions(true),
      timeMachineHoldings: null
    })

    // Grouped live holdings view
    const groupedHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'CNY',
        initialTab: 'positions',
        initialPositionsViewMode: 'grouped'
      })
    )
    expect(groupedHtml).toContain('data-testid="holdings-view-mode-toggle"')
    expect(groupedHtml).toContain('data-testid="holdings-view-mode-flat"')
    expect(groupedHtml).toContain('data-testid="holdings-view-mode-grouped"')
    expect(groupedHtml).toContain('data-testid="holdings-time-machine-btn"')
    expect(groupedHtml).toContain('data-testid="holdings-time-machine-date"')
    expect(groupedHtml).toContain('data-testid="holdings-group-header-equity_us"')
    expect(groupedHtml).toContain('data-testid="holdings-group-header-etf"')
    expect(groupedHtml).toContain('data-testid="holdings-group-weight-equity_us"')
    expect(groupedHtml).toContain(CANARY_FMT)
    expect(groupedHtml).not.toMatch(HAN_RE)
    expect(groupedHtml).not.toMatch(EMOJI_RE)
    expect(groupedHtml).not.toMatch(UNRESOLVED_SLOT_RE)

    // Collapsed group hides child row while keeping subtotal header
    const collapsedHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'CNY',
        initialTab: 'positions',
        initialPositionsViewMode: 'grouped',
        initialCollapsedGroups: ['equity_us']
      })
    )
    expect(collapsedHtml).toContain('data-testid="holdings-group-header-equity_us" data-collapsed="true"')
    expect(collapsedHtml).not.toContain('Apple Inc.')
    expect(collapsedHtml).toContain('CSI 300 ETF')

    // Portfolio Time Machine active banner + historical rows + missing quote badge
    applyStoreState({
      timeMachineHoldings: makeTimeMachineFixture(true),
      security: { ...UNLOCKED_SEC, privacyBlur: false }
    })
    const tmHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'CNY',
        initialTab: 'positions',
        initialPositionsViewMode: 'flat'
      })
    )
    expect(tmHtml).toContain('data-testid="holdings-time-machine-banner"')
    expect(tmHtml).toContain('Viewing historical holdings snapshot as of 2026-06-30')
    expect(tmHtml).toContain('data-testid="holdings-time-machine-reset-btn"')
    expect(tmHtml).toContain('Back to Today')
    expect(tmHtml).toContain('1 missing quote(s)')
    expect(tmHtml).toContain(CANARY_FMT)
    expect(tmHtml).not.toMatch(HAN_RE)
    expect(tmHtml).not.toMatch(EMOJI_RE)

    // Privacy Blur ON: zero leakage of 8362517 across both grouped subtotals and Time Machine banner/rows
    applyStoreState({
      security: { ...UNLOCKED_SEC, privacyBlur: true }
    })
    const maskedTmHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'CNY',
        initialTab: 'positions',
        initialPositionsViewMode: 'grouped'
      })
    )
    expect(maskedTmHtml).toContain('••••••')
    expect(maskedTmHtml).not.toContain(CANARY)
    expect(maskedTmHtml).not.toContain(CANARY_FMT)
    expect(maskedTmHtml).not.toContain('Private Broker')
    expect(maskedTmHtml).not.toContain('Savings Vault')
  })

  it('3. TransferReviewModal & ActivitiesExplorerPanel render transfer matching workflow and mask canary 8362517', () => {
    setLocale('en')
    applyStoreState({
      security: { ...UNLOCKED_SEC, privacyBlur: false },
      accounts: makeAccounts(true),
      unmatchedTransfers: makeUnmatchedTransfers(true)
    })

    const explorerHtml = renderToStaticMarkup(React.createElement(ActivitiesExplorerPanel))
    expect(explorerHtml).toContain('data-testid="activities-transfer-review-btn"')
    expect(explorerHtml).toContain('Match Transfers')
    expect(explorerHtml).not.toMatch(HAN_RE)
    expect(explorerHtml).not.toMatch(EMOJI_RE)

    const modalHtml = renderToStaticMarkup(
      React.createElement(TransferReviewModal, { open: true, onClose: () => {} })
    )
    expect(modalHtml).toContain('data-testid="transfer-review-modal"')
    expect(modalHtml).toContain('data-testid="transfer-review-link-btn"')
    expect(modalHtml).toContain('data-testid="transfer-pair-row-pair-001"')
    expect(modalHtml).toContain('95% match')
    expect(modalHtml).toContain('1d gap')
    expect(modalHtml).toContain(CANARY_FMT)
    expect(modalHtml).not.toMatch(HAN_RE)
    expect(modalHtml).not.toMatch(EMOJI_RE)
    expect(modalHtml).not.toMatch(UNRESOLVED_SLOT_RE)

    applyStoreState({ security: { ...UNLOCKED_SEC, privacyBlur: true } })
    const maskedModalHtml = renderToStaticMarkup(
      React.createElement(TransferReviewModal, { open: true, onClose: () => {} })
    )
    expect(maskedModalHtml).toContain('••••••')
    expect(maskedModalHtml).not.toContain(CANARY)
    expect(maskedModalHtml).not.toContain(CANARY_FMT)
    expect(maskedModalHtml).not.toContain('Wire transfer')
  })

  it('4. TransactionModal provides exact 3-way Pre-Tax Gross / Withholding Tax / Net Received calculator for DIVIDEND & INTEREST', () => {
    // Pure integer math verification: Gross + Tax -> Net
    const fromGross = computeDividendThreeWay({
      editedField: 'gross',
      grossStr: '1000.00',
      taxStr: '150.00',
      netStr: '',
      anchor: 'gross',
      currency: 'USD'
    })
    expect(fromGross.grossMinor).toBe(100_000)
    expect(fromGross.taxMinor).toBe(15_000)
    expect(fromGross.netMinor).toBe(85_000)
    expect(fromGross.netStr).toBe('850.00')
    expect(fromGross.effectiveTaxRatePct).toBeCloseTo(15, 4)

    // Net + Tax -> Gross
    const fromNet = computeDividendThreeWay({
      editedField: 'net',
      grossStr: '',
      taxStr: '150.00',
      netStr: '850.00',
      anchor: 'net',
      currency: 'USD'
    })
    expect(fromNet.netMinor).toBe(85_000)
    expect(fromNet.grossMinor).toBe(100_000)
    expect(fromNet.grossStr).toBe('1000.00')

    // Tax edited while anchored to Net -> recalculates Gross
    const taxUpdated = computeDividendThreeWay({
      editedField: 'tax',
      grossStr: '1000.00',
      taxStr: '200.00',
      netStr: '850.00',
      anchor: 'net',
      currency: 'USD'
    })
    expect(taxUpdated.grossStr).toBe('1050.00')
    expect(taxUpdated.grossMinor).toBe(105_000)

    // SSR rendering in DIVIDEND and INTEREST modes
    setLocale('en')
    applyStoreState({
      security: UNLOCKED_SEC,
      accounts: makeAccounts(false),
      assets: makePositions(false).map((p) => p.asset)
    })

    for (const mode of ['DIVIDEND', 'INTEREST'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(TransactionModal, { open: true, onClose: () => {}, initialMode: mode })
      )
      expect(html).toContain('data-testid="tx-dividend-3way-calc"')
      expect(html).toContain('data-testid="tx-pretax-gross-input"')
      expect(html).toContain('data-testid="tx-withholding-tax-input"')
      expect(html).toContain('data-testid="tx-net-received-input"')
      expect(html).not.toMatch(HAN_RE)
      expect(html).not.toMatch(EMOJI_RE)
      expect(html).not.toMatch(UNRESOLVED_SLOT_RE)
    }
  })

  it('5. AiCopilotDrawer detects & parses pasted CSV/TSV text 100% offline into editable NlActionDraftCards', () => {
    const csvSample = [
      'date,type,symbol,quantity,price,currency',
      '2026-12-10,BUY,AAPL,10,210.50,USD',
      '2026-12-12,SELL,AAPL,5,220.00,USD'
    ].join('\n')

    expect(looksLikeDelimitedCsvText(csvSample)).toBe(true)
    expect(looksLikeDelimitedCsvText('Buy 10 AAPL at 210')).toBe(false)

    const parsed = parsePastedCsvToNlDrafts(csvSample, {
      defaultAccountId: 'acc-1',
      defaultAccountName: 'Core Broker',
      defaultCurrency: 'USD',
      baseCurrency: 'CNY'
    })
    expect(parsed.detected).toBe(true)
    expect(parsed.drafts.length).toBe(2)
    expect(parsed.drafts[0].kind).toBe('record_trade')
    expect(parsed.drafts[0].side).toBe('BUY')
    expect(parsed.drafts[0].symbol).toBe('AAPL')
    expect(parsed.drafts[0].quantity).toBe(10)
    expect(parsed.drafts[1].side).toBe('SELL')

    // TSV support check
    const tsvSample = 'date\ttype\tsymbol\tquantity\tprice\tcurrency\n2026-12-11\tBUY\tMSFT\t4\t420\tUSD'
    expect(looksLikeDelimitedCsvText(tsvSample)).toBe(true)
    const parsedTsv = parsePastedCsvToNlDrafts(tsvSample, { defaultCurrency: 'USD' })
    expect(parsedTsv.drafts.length).toBe(1)
    expect(parsedTsv.drafts[0].symbol).toBe('MSFT')

    // SSR render banner + editable draft cards inside AiCopilotDrawer
    setLocale('en')
    applyStoreState({
      security: UNLOCKED_SEC,
      accounts: makeAccounts(false)
    })
    const drawerHtml = renderToStaticMarkup(
      React.createElement(AiCopilotDrawer, {
        initialCsvPasteBanner: {
          presetId: parsed.presetId,
          presetName: parsed.presetName,
          totalRows: parsed.totalRows,
          validCount: parsed.drafts.length
        },
        initialPendingDrafts: parsed.drafts
      })
    )
    expect(drawerHtml).toContain('data-testid="ai-drawer-csv-paste-banner"')
    expect(drawerHtml).toContain('Parsed 2/2 CSV row(s) offline')
    expect(drawerHtml).toContain('data-testid="ai-nl-action-cards"')
    expect(drawerHtml).toContain('AAPL')
    expect(drawerHtml).not.toMatch(HAN_RE)
    expect(drawerHtml).not.toMatch(EMOJI_RE)
    expect(drawerHtml).not.toMatch(UNRESOLVED_SLOT_RE)
  })

  it('6. HealthCenterModal renders category tabs, 1-click Fix, Dismiss/Restore, StatusBar wiring, and masks canary 8362517', () => {
    setLocale('en')
    applyStoreState({
      security: { ...UNLOCKED_SEC, privacyBlur: false },
      healthCenter: makeHealthCenter(true)
    })

    const statusBarHtml = renderToStaticMarkup(React.createElement(StatusBar))
    expect(statusBarHtml).toContain('data-testid="statusbar-health-center-btn"')
    expect(statusBarHtml).toContain('data-testid="statusbar-health-count"')
    expect(statusBarHtml).not.toMatch(HAN_RE)
    expect(statusBarHtml).not.toMatch(EMOJI_RE)

    const allHtml = renderToStaticMarkup(
      React.createElement(HealthCenterModal, { open: true, onClose: () => {}, initialTab: 'all' })
    )
    expect(allHtml).toContain('data-testid="health-center-modal"')
    expect(allHtml).toContain('data-testid="health-center-tab-all"')
    expect(allHtml).toContain('data-testid="health-center-tab-prices"')
    expect(allHtml).toContain('data-testid="health-center-tab-fx"')
    expect(allHtml).toContain('data-testid="health-center-tab-transfers"')
    expect(allHtml).toContain('data-testid="health-center-tab-accounts"')
    expect(allHtml).toContain('data-testid="health-center-tab-xray"')
    expect(allHtml).toContain('data-testid="health-center-tab-dismissed"')
    expect(allHtml).toContain('data-testid="health-issue-fix-prices:missing:ast-aapl"')
    expect(allHtml).toContain('data-testid="health-issue-dismiss-prices:missing:ast-aapl"')
    expect(allHtml).toContain('data-testid="health-center-open-doctor-btn"')
    expect(allHtml).toContain(CANARY_FMT)
    expect(allHtml).not.toMatch(HAN_RE)
    expect(allHtml).not.toMatch(EMOJI_RE)
    expect(allHtml).not.toMatch(UNRESOLVED_SLOT_RE)

    // Dismissed tab displays Restore button
    const dismissedHtml = renderToStaticMarkup(
      React.createElement(HealthCenterModal, {
        open: true,
        onClose: () => {},
        initialTab: 'dismissed'
      })
    )
    expect(dismissedHtml).toContain('data-testid="health-issue-restore-xray:single_holding_concentration"')
    expect(dismissedHtml).not.toContain('data-testid="health-issue-fix-xray:single_holding_concentration"')

    // Privacy Blur ON: zero leakage of 8362517 across transfer & account issue messages
    applyStoreState({ security: { ...UNLOCKED_SEC, privacyBlur: true } })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(HealthCenterModal, { open: true, onClose: () => {}, initialTab: 'all' })
    )
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain(CANARY)
    expect(maskedHtml).not.toContain(CANARY_FMT)
    expect(maskedHtml).not.toContain('Savings Vault')
  })

  it('7. OverviewView < Prev / Next > period stepping shifts historical windows and disables Next at latest', () => {
    const pts = makeTwrSeries120d()
    const latestSlice = sliceTwrPointsForPeriod(pts, '1M', 0)
    expect(latestSlice.canStepPrev).toBe(true)
    expect(latestSlice.canStepNext).toBe(false)
    expect(latestSlice.points.length).toBeGreaterThan(20)

    const prevSlice = sliceTwrPointsForPeriod(pts, '1M', 1)
    expect(prevSlice.canStepNext).toBe(true)
    expect(prevSlice.endDate! < latestSlice.endDate!).toBe(true)

    setLocale('en')
    applyStoreState({
      security: UNLOCKED_SEC,
      settings: DEFAULT_APP_SETTINGS,
      overview: makeOverviewFixture(pts),
      accounts: makeAccounts(false),
      positions: makePositions(false)
    })

    const latestHtml = renderToStaticMarkup(
      React.createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'CNY',
        initialTimeframe: '1M',
        initialPeriodOffset: 0
      })
    )
    expect(latestHtml).toContain('data-testid="overview-health-center-btn"')
    expect(latestHtml).toContain('data-testid="overview-period-prev-btn"')
    expect(latestHtml).toContain('data-testid="overview-period-next-btn"')
    expect(latestHtml).toContain('data-testid="overview-period-range-label"')
    expect(latestHtml).toMatch(/data-testid="overview-period-next-btn"[^>]*disabled=""/)
    expect(latestHtml).toContain(`${latestSlice.startDate} – ${latestSlice.endDate}`)
    expect(latestHtml).not.toMatch(HAN_RE)
    expect(latestHtml).not.toMatch(EMOJI_RE)

    const steppedHtml = renderToStaticMarkup(
      React.createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'CNY',
        initialTimeframe: '1M',
        initialPeriodOffset: 1
      })
    )
    expect(steppedHtml).toContain(`${prevSlice.startDate} – ${prevSlice.endDate}`)
    expect(steppedHtml).not.toMatch(/data-testid="overview-period-next-btn"[^>]*disabled=""/)
  })

  it('8. SettingsView renders 4 mini visual theme preview cards, 3-way kr_red_blue P&L selector, and readable ZIP export button', () => {
    const tokensCss = fs.readFileSync(
      path.resolve(__dirname, '../../src/renderer/styles/tokens.css'),
      'utf8'
    )
    expect(tokensCss).toContain(":root[data-pnl-color='kr_red_blue']")
    expect(tokensCss).toContain(":root[data-theme='dark'][data-pnl-color='kr_red_blue']")
    expect(tokensCss).toContain('#7aa2e3')
    expect(tokensCss).toContain('#2563eb')

    setLocale('en')
    applyStoreState({
      activeProfile: 'real',
      security: UNLOCKED_SEC,
      accentPreset: 'brass',
      colorConvention: 'kr_red_blue'
    })

    const html = renderToStaticMarkup(
      React.createElement(SettingsView, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'CNY'
      })
    )
    expect(html).toContain('data-testid="theme-preview-card-brass"')
    expect(html).toContain('data-testid="theme-preview-card-slate"')
    expect(html).toContain('data-testid="theme-preview-card-lavender"')
    expect(html).toContain('data-testid="theme-preview-card-stone"')
    expect(html).toContain('data-testid="settings-pnl-color-selector"')
    expect(html).toContain('data-testid="pnl-color-cn_red_up"')
    expect(html).toContain('data-testid="pnl-color-intl_green_up"')
    expect(html).toContain('data-testid="pnl-color-kr_red_blue"')
    expect(html).toContain('JP/KR Red-Up / Blue-Down')
    expect(html).toContain('data-testid="settings-export-portable-zip-btn"')
    expect(html).toContain('Export All Data (Readable ZIP)')
    const appearanceStart = html.indexOf('data-testid="settings-appearance-section"')
    const appearanceEnd = html.indexOf('</section>', appearanceStart)
    const appearanceHtml = html.slice(appearanceStart, appearanceEnd + '</section>'.length)
    expect(appearanceHtml).not.toMatch(HAN_RE)
    expect(appearanceHtml).not.toMatch(EMOJI_RE)
    expect(appearanceHtml).not.toMatch(UNRESOLVED_SLOT_RE)
    expect(html).not.toMatch(EMOJI_RE)
    expect(html).not.toMatch(UNRESOLVED_SLOT_RE)
  })

  it('9. CsvImportModal renders Saved Custom Mapping Profiles bar and masks saved names under privacyBlur', () => {
    const savedMappings: CustomCsvMappingProfile[] = [
      {
        id: 'map-1',
        name: 'Regional Broker Secret 8362517',
        mapping: {
          eventDateCol: 0,
          eventTypeCol: 1,
          symbolCol: 2,
          quantityCol: 3,
          unitPriceCol: 4
        },
        feeHandling: 'source_included',
        defaultCurrency: 'HKD',
        updatedAt: '2026-12-15T00:00:00Z'
      }
    ]

    setLocale('en')
    applyStoreState({
      security: { ...UNLOCKED_SEC, privacyBlur: false },
      accounts: makeAccounts(false),
      customCsvMappings: savedMappings
    })

    const html = renderToStaticMarkup(
      React.createElement(CsvImportModal, { open: true, onClose: () => {} })
    )
    expect(html).toContain('data-testid="csv-saved-mappings-select"')
    expect(html).toContain('data-testid="csv-save-mapping-btn"')
    expect(html).toContain('data-testid="csv-delete-mapping-btn"')
    expect(html).toContain('Regional Broker Secret 8362517')
    expect(html).not.toMatch(HAN_RE)
    expect(html).not.toMatch(EMOJI_RE)
    expect(html).not.toMatch(UNRESOLVED_SLOT_RE)

    applyStoreState({ security: { ...UNLOCKED_SEC, privacyBlur: true } })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(CsvImportModal, { open: true, onClose: () => {} })
    )
    expect(maskedHtml).not.toContain(CANARY)
    expect(maskedHtml).not.toContain('Regional Broker Secret')
  })

  it('10. MobileSyncCompanionSection renders LAN Wi-Fi QR card, auto-republish toggle, Create/Edit/Reverse strict human review, and masks canary 8362517', () => {
    const lanUri = 'gildstep://lan/v1?url=http%3A%2F%2F192.168.1.42%3A19455&token=abc123'
    const lanStatus: LanSyncStatus = {
      running: true,
      lanUrl: 'http://192.168.1.42:19455',
      lanIp: '192.168.1.42',
      port: 19455,
      pairingUri: lanUri,
      qrMatrix: generateQrMatrix(lanUri, 'M'),
      startedAt: '2026-12-15T12:00:00Z',
      expiresAt: new Date(Date.now() + 14 * 60 * 1000).toISOString(),
      idleTimeoutMs: 15 * 60 * 1000,
      requestsServed: 3,
      draftsReceivedCount: 2,
      lastActivityAt: '2026-12-15T12:01:00Z'
    }

    const syncStatus: SyncMirrorStatusResult = {
      settings: {
        enabled: true,
        mode: 'folder',
        folderPath: 'D:\\Sync\\Gildstep',
        webdavUrl: '',
        webdavUsername: '',
        webdavRemoteDir: 'gildstep-sync',
        allowLocalHttpWebdav: false,
        maxSnapshots: 10,
        deviceId: 'dev-1',
        deviceName: 'Desktop-1',
        hasSavedPassphrase: true,
        hasSavedWebdavPassword: false,
        safeStorageAvailable: true,
        lastSyncedRevision: 9,
        lastSyncedAt: '2026-12-15T11:55:00Z',
        lastSyncedSha256: 'a'.repeat(64),
        lastSyncedFile: 'snap.gsbackup',
        publishMobileProjection: true,
        autoPublishMobileProjection: true
      },
      remoteManifest: null,
      remoteStatus: 'in_sync',
      statusMessage: 'In sync'
    }

    const inbox: MobileDraftInboxScanResult = {
      scannedAt: '2026-12-15T12:02:00Z',
      totalFilesScanned: 3,
      pendingCount: 3,
      duplicateSkippedCount: 0,
      rejectedFiles: [],
      items: [
        {
          fileName: 'draft-1.gsdraft',
          draftId: 'draft-create-1',
          idempotencyKey: 'idem-c1',
          deviceId: 'phone-1',
          seq: 1,
          createdAt: '2026-12-15T12:00:00Z',
          baseLedgerRevision: 9,
          draftKind: 'transaction_draft',
          payload: {
            eventDate: '2026-12-15',
            currency: 'USD',
            amountMinor: toMinorUnits(500, 'USD'),
            symbol: 'VOO',
            note: 'Regular buy'
          },
          sha256: '1'.repeat(64),
          sizeBytes: 512,
          status: 'pending'
        },
        {
          fileName: 'draft-2.gsdraft',
          draftId: 'draft-edit-8362517',
          idempotencyKey: 'idem-e1',
          deviceId: 'phone-1',
          seq: 2,
          createdAt: '2026-12-15T12:01:00Z',
          baseLedgerRevision: 9,
          draftKind: 'edit_activity_draft',
          payload: {
            eventDate: '2026-12-14',
            currency: 'USD',
            amountMinor: toMinorUnits(83625.17, 'USD'),
            symbol: 'AAPL',
            targetEventId: 'ev-target-8362517',
            quantityScaled: toScaledQty(400),
            priceScaled: toScaledPrice(209.06),
            reason: 'Fix fill price 8362517'
          },
          sha256: '2'.repeat(64),
          sizeBytes: 640,
          status: 'pending'
        },
        {
          fileName: 'draft-3.gsdraft',
          draftId: 'draft-rev-1',
          idempotencyKey: 'idem-r1',
          deviceId: 'phone-1',
          seq: 3,
          createdAt: '2026-12-15T12:02:00Z',
          baseLedgerRevision: 9,
          draftKind: 'reverse_activity_draft',
          payload: {
            eventDate: '2026-12-13',
            currency: 'USD',
            amountMinor: toMinorUnits(1000, 'USD'),
            symbol: 'MSFT',
            targetEventId: 'ev-dup-002',
            reason: 'Duplicate entry on phone'
          },
          sha256: '3'.repeat(64),
          sizeBytes: 480,
          status: 'pending'
        }
      ]
    }

    setLocale('en')
    applyStoreState({
      activeProfile: 'real',
      security: { ...UNLOCKED_SEC, privacyBlur: false },
      accounts: makeAccounts(false),
      syncMirrorStatus: syncStatus,
      lanSyncStatus: lanStatus,
      mobileDraftInbox: inbox
    })

    const html = renderToStaticMarkup(React.createElement(MobileSyncCompanionSection))
    expect(html).toContain('data-testid="mobile-proj-auto-republish-toggle"')
    expect(html).toContain('data-testid="mobile-lan-sync-card"')
    expect(html).toContain('data-testid="mobile-lan-sync-toggle-btn"')
    expect(html).toContain('data-testid="mobile-lan-sync-active-panel"')
    expect(html).toContain('data-testid="mobile-lan-url"')
    expect(html).toContain('http://192.168.1.42:19455')
    expect(html).toContain('data-testid="mobile-lan-countdown"')
    expect(html).toContain('data-testid="mobile-lan-qr-svg"')
    expect(html).toContain('data-testid="mobile-lan-sync-stop-btn"')
    expect(html).toContain('data-testid="mobile-draft-human-review-notice"')
    expect(html).toContain('Strict Human Review')
    expect(html).toContain('immediately republishes the updated encrypted .gsproj back to your phone')
    expect(html).toContain('data-testid="mobile-draft-op-badge-draft-create-1"')
    expect(html).toContain('data-testid="mobile-draft-op-badge-draft-edit-8362517"')
    expect(html).toContain('data-testid="mobile-draft-op-badge-draft-rev-1"')
    expect(html).toContain('ev-target-8362517')
    expect(html).toContain('Fix fill price 8362517')
    expect(html).toContain('Duplicate entry on phone')
    expect(html).not.toMatch(/type="checkbox"[^>]*auto.?commit/i)
    expect(html.toLowerCase()).not.toContain('auto-commit')
    expect(html).not.toMatch(HAN_RE)
    expect(html).not.toMatch(EMOJI_RE)
    expect(html).not.toMatch(UNRESOLVED_SLOT_RE)

    // Privacy Blur ON: zero leakage of 8362517 across edit targetEventId, amount, reason, or data-testid
    applyStoreState({ security: { ...UNLOCKED_SEC, privacyBlur: true } })
    const maskedHtml = renderToStaticMarkup(React.createElement(MobileSyncCompanionSection))
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain(CANARY)
    expect(maskedHtml).not.toContain(CANARY_FMT)
    expect(maskedHtml).not.toContain('Fix fill price')
    expect(maskedHtml).not.toContain('192.168.1.42')
  })
})
