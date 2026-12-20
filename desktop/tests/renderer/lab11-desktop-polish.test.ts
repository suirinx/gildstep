import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_IBKR_GATEWAY_BASE_URL,
  type AppUpdateStateSnapshot,
  type BrokerLiveConfigSnapshot,
  type BrokerLiveSnapshot,
  type BrokerPendingOrderCheck,
  type ComputedPosition,
  type SecurityStatus
} from '../../src/shared/types/domain'
import {
  formatCleanQuoteSourceName,
  formatQuoteFreshnessLabel
} from '../../src/shared/engine/quoteFreshness'
import { computeBrokerLiveAnalytics } from '../../src/shared/engine/brokerLiveAnalytics'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import { useAppStore } from '../../src/renderer/stores/useAppStore'
import { BrokerLiveHubPanel } from '../../src/renderer/components/v191/BrokerLiveHubPanel'
import { PendingOrderCheckBanner } from '../../src/renderer/components/v191/PendingOrderCheckBanner'
import { BrokerSyncSection } from '../../src/renderer/components/settings/BrokerSyncSection'
import {
  SyncCenterSection,
  resolveSafeSyncErrorToast
} from '../../src/renderer/components/settings/SyncCenterSection'
import { Sidebar } from '../../src/renderer/components/layout/Sidebar'
import { HoldingsView } from '../../src/renderer/views/HoldingsView'
import { OverviewView } from '../../src/renderer/views/OverviewView'
import { SettingsView } from '../../src/renderer/views/SettingsView'

const originalStoreInitial = { ...useAppStore.getInitialState() }
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /\p{Extended_Pictographic}/u
const PRIVACY_CANARY = '8362517'

const UNLOCKED_SEC: SecurityStatus = {
  lockConfigState: 'active',
  isLockEnabled: true,
  isLocked: false,
  privacyBlur: false,
  sessionEpoch: 2,
  failedAttempts: 0,
  lockedUntilIso: null
}

function applyStoreState(patch: Partial<ReturnType<typeof useAppStore.getInitialState>>): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

function setLocale(locale: 'zh-CN' | 'en'): void {
  applyStoreState({
    localeState: { preference: locale, resolvedLocale: locale, systemLocale: locale }
  })
  setRendererLocale(locale)
}

function makeBrokerConfig(overrides: Partial<BrokerLiveConfigSnapshot> = {}): BrokerLiveConfigSnapshot {
  return {
    mode: 'real',
    readOnlyLock: true,
    liveTradingBetaEnabled: false,
    pendingOrderChecks: [],
    ibkrFlexConfigured: true,
    ibkrFlexQueryId: '994210',
    ibkrGateway: {
      enabled: true,
      baseUrl: DEFAULT_IBKR_GATEWAY_BASE_URL,
      allowSelfSignedLoopbackTls: true,
      defaultAccountId: 'U1088421',
      lastConnectedAt: '2026-12-20T09:00:00.000Z',
      lastTickleAt: '2026-12-20T09:05:00.000Z',
      lastAuthState: 'authenticated',
      lastError: null
    },
    schwabConfigured: true,
    schwabTokenExpiresAt: '2026-12-20T12:00:00.000Z',
    schwabHasAccountHash: true,
    planAEnforced: true,
    approvalTtlSeconds: 90,
    providers: [],
    ...overrides
  }
}

function makeBrokerSnapshot(): BrokerLiveSnapshot {
  const accounts: BrokerLiveSnapshot['accounts'] = [
    {
      provider: 'ibkr',
      accountId: 'U1088421',
      accountAlias: 'IBKR Main',
      accountType: 'MARGIN',
      currency: 'USD',
      netLiquidationMinor: 12000000,
      cashBalanceMinor: 2000000,
      buyingPowerMinor: 4000000,
      equityWithLoanMinor: 11800000,
      maintenanceMarginMinor: 1500000,
      initialMarginMinor: 1800000,
      excessLiquidityMinor: 10300000,
      unrealizedPnlMinor: 500000,
      realizedPnlMinor: 100000,
      marginUtilizationPct: 14.5,
      updatedAt: '2026-12-20T09:10:00.000Z'
    }
  ]
  const positions: BrokerLiveSnapshot['positions'] = [
    {
      id: 'ibkr-aapl',
      provider: 'ibkr',
      accountId: 'U1088421',
      symbol: 'AAPL',
      conid: '265598',
      name: 'Apple Inc.',
      market: 'US',
      assetClass: 'equity_us',
      sector: 'Technology',
      currency: 'USD',
      quantity: 10,
      quantityScaled: toScaledQty(10),
      avgCostPrice: 200,
      marketPrice: 220,
      marketValueMinor: 220000,
      marketValueBaseMinor: 220000,
      costBasisMinor: 200000,
      costBasisBaseMinor: 200000,
      unrealizedPnlMinor: 20000,
      unrealizedPnlBaseMinor: 20000,
      unrealizedPnlPct: 10,
      dayPnlMinor: 1500,
      weightPct: 18.3,
      isOption: false
    }
  ]
  const optionPositions: BrokerLiveSnapshot['optionPositions'] = []
  const workingOrders: BrokerLiveSnapshot['workingOrders'] = [
    {
      orderId: 'ORD-901',
      provider: 'ibkr',
      accountId: 'U1088421',
      symbol: 'AAPL',
      conid: '265598',
      side: 'BUY',
      orderType: 'LMT',
      tif: 'DAY',
      quantity: 2,
      filledQuantity: 0,
      remainingQuantity: 2,
      limitPrice: 210,
      stopPrice: null,
      currency: 'USD',
      status: 'WORKING',
      submittedAt: '2026-12-20T09:02:00.000Z',
      updatedAt: '2026-12-20T09:02:00.000Z'
    }
  ]
  const analytics = computeBrokerLiveAnalytics({
    baseCurrency: 'USD',
    fxRatesToBase: { USD: 1 },
    accounts,
    positions,
    optionPositions,
    localPositions: []
  })
  return {
    mode: 'real',
    fetchedAt: '2026-12-20T09:10:00.000Z',
    baseCurrency: 'USD',
    fxRatesUsed: { USD: 1 },
    providerStatuses: [],
    accounts,
    positions,
    optionPositions,
    workingOrders,
    analytics,
    overlap: analytics.overlaps,
    optionsDte: analytics.optionsDteBuckets,
    ledgerDiff: analytics.ledgerDiff,
    warnings: []
  }
}

function makePosition(overrides: Partial<ComputedPosition> = {}): ComputedPosition {
  return {
    assetId: 'asset-aapl',
    accountId: 'acc-1',
    effectiveGroupId: 'grp-1',
    includeInInvestment: true,
    asset: {
      id: 'asset-aapl',
      symbol: 'AAPL',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Apple Inc.',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      minTradeMinor: 0,
      defaultFeeBps: 0,
      includeInInvestment: true,
      accountId: 'acc-1',
      groupId: 'grp-1',
      metadataJson: null,
      archived: false
    },
    quantityScaled: toScaledQty(10),
    pendingBuyAmountMinor: 0,
    avgCostUnitPriceScaled: toScaledPrice(200),
    costBasisMinor: toMinorUnits(2000, 'USD'),
    costBasisBaseMinor: toMinorUnits(14400, 'CNY'),
    marketPriceScaled: toScaledPrice(220),
    priceSource: 'yahoo',
    priceUnit: 'share',
    quoteAt: new Date(Date.now() - 3 * 60_000).toISOString(),
    navDate: null,
    isManualOverride: false,
    marketValueMinor: toMinorUnits(2200, 'USD'),
    marketValueBaseMinor: toMinorUnits(15840, 'CNY'),
    fxRateToBaseMicros: 7_200_000,
    missingPrice: false,
    missingFx: false,
    pricePnlBaseMinor: toMinorUnits(1440, 'CNY'),
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    realizedPnlBaseMinor: 0,
    unrealizedPnlBaseMinor: toMinorUnits(1440, 'CNY'),
    totalNetPnlBaseMinor: toMinorUnits(1440, 'CNY'),
    returnRatio: 0.1,
    ...overrides
  }
}

function makeUpdateState(updateAvailable: boolean): AppUpdateStateSnapshot {
  return {
    settings: {
      autoCheckOnStartup: true,
      autoDownloadUpdates: false
    },
    download: {
      status: updateAvailable ? 'available' : 'idle',
      targetVersion: updateAvailable ? '1.1.1' : null,
      assetName: updateAvailable ? 'Gildstep-Setup-1.1.1.exe' : null,
      isPortableRuntime: false,
      downloadedBytes: 0,
      totalBytes: 0,
      progressPct: 0,
      sha256Verified: false,
      downloadedPath: null,
      backupPathBeforeUpgrade: null,
      errorMessage: null,
      updatedAt: '2026-12-20T08:00:00.000Z'
    },
    lastCheck: {
      currentVersion: '1.1.0',
      latestVersion: updateAvailable ? '1.1.1' : '1.1.0',
      updateAvailable,
      releaseName: updateAvailable ? 'v1.1.1' : 'v1.1.0',
      releaseUrl: 'https://github.com/suirinx/gildstep/releases',
      publishedAt: '2026-12-20T07:00:00.000Z',
      releaseNotesSummary: 'Lab update',
      checkedAt: '2026-12-20T08:00:00.000Z',
      status: updateAvailable ? 'update_available' : 'up_to_date',
      errorMessage: null
    }
  }
}

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial, true)
  setRendererLocale('zh-CN')
  vi.restoreAllMocks()
})

describe('Lab 1.1 Desktop Renderer Polish & Security Hardening Suite', () => {
  it('1. hides live order UI by default under Beta gate, disables Settings read-only unlock without Beta/reconcile, and reveals Beta badge + banner once opted in', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      setLocale(locale)
      applyStoreState({
        security: UNLOCKED_SEC,
        brokerLiveConfig: makeBrokerConfig({ liveTradingBetaEnabled: false, readOnlyLock: true }),
        brokerLiveSnapshot: makeBrokerSnapshot()
      })

      const offHtml = renderToStaticMarkup(React.createElement(BrokerLiveHubPanel))
      expect(offHtml).toContain('data-testid="broker-live-beta-disabled-notice"')
      expect(offHtml).toContain('data-testid="broker-live-holdings-table"')
      expect(offHtml).toContain('data-testid="broker-live-orders-panel"')
      expect(offHtml).not.toContain('data-testid="broker-order-ticket-form"')
      expect(offHtml).not.toContain('data-testid="broker-whatif-btn"')
      expect(offHtml).not.toContain('data-testid="broker-submit-approval-btn"')
      expect(offHtml).not.toContain('data-testid="broker-header-unlock-btn"')
      expect(offHtml).not.toContain('data-testid="broker-order-cancel-btn-ORD-901"')
      expect(offHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(offHtml).not.toMatch(HAN_RE)

      // SettingsView blocks plain read-only unlock when Beta is OFF
      const settingsHtml = renderToStaticMarkup(React.createElement(SettingsView))
      expect(settingsHtml).toContain('data-testid="settings-broker-readonly-blocked-hint"')
      expect(settingsHtml).toMatch(/data-testid="toggle-broker-readonly-lock"[^>]*disabled=""/)

      // BrokerSyncSection renders opt-in Beta gate card
      const settingsBrokerHtml = renderToStaticMarkup(React.createElement(BrokerSyncSection))
      expect(settingsBrokerHtml).toContain('data-testid="broker-live-beta-gate-card"')
      expect(settingsBrokerHtml).toContain('data-testid="broker-live-beta-toggle"')

      // Opted IN: reveals Beta badge, testing-only banner, and order controls
      applyStoreState({
        brokerLiveConfig: makeBrokerConfig({ liveTradingBetaEnabled: true, readOnlyLock: true })
      })
      const onHtml = renderToStaticMarkup(React.createElement(BrokerLiveHubPanel))
      expect(onHtml).toContain('data-testid="broker-live-beta-badge"')
      expect(onHtml).toContain('data-testid="broker-live-beta-banner"')
      expect(onHtml).toContain('data-testid="broker-order-ticket-form"')
      expect(onHtml).toContain('data-testid="broker-header-unlock-btn"')
      expect(onHtml).toContain('data-testid="broker-order-cancel-btn-ORD-901"')
      expect(onHtml).not.toContain('data-testid="broker-live-beta-disabled-notice"')
      if (locale === 'en') expect(onHtml).not.toMatch(HAN_RE)
    }
  })

  it('2. renders ALL Pending Order Checks with per-item confirm buttons, all 4 actions, privacy disable+masking, zero duplicate on broker_live tab, and symbol-free ambiguous toast', () => {
    const allSevenChecks: BrokerPendingOrderCheck[] = [
      {
        id: 'chk-1',
        provider: 'ibkr',
        maskedAccountSuffix: `****${PRIVACY_CANARY}`,
        symbol: `BUY${PRIVACY_CANARY}`,
        side: 'BUY',
        action: 'BUY',
        brokerOrderId: `ORD-${PRIVACY_CANARY}`,
        timestamp: '2026-12-20T09:30:00.000Z',
        reason: 'unknown_order_outcome'
      },
      {
        id: 'chk-2',
        provider: 'schwab',
        maskedAccountSuffix: '****8841',
        symbol: 'MSFT',
        side: 'SELL',
        action: 'SELL',
        brokerOrderId: 'ORD-2',
        timestamp: '2026-12-20T09:31:00.000Z',
        reason: 'unknown_order_outcome'
      },
      {
        id: 'chk-3',
        provider: 'ibkr',
        maskedAccountSuffix: '****4421',
        symbol: 'NVDA',
        side: 'BUY',
        action: 'CANCEL',
        brokerOrderId: 'ORD-3',
        timestamp: '2026-12-20T09:32:00.000Z',
        reason: 'unknown_order_outcome'
      },
      {
        id: 'chk-4',
        provider: 'schwab',
        maskedAccountSuffix: '****',
        symbol: 'TSLA',
        side: 'SELL',
        action: 'REPLACE',
        brokerOrderId: 'ORD-4',
        timestamp: '2026-12-20T09:33:00.000Z',
        reason: 'unknown_order_outcome'
      },
      {
        id: 'chk-5',
        provider: 'ibkr',
        maskedAccountSuffix: '****4421',
        symbol: 'AMZN',
        side: 'BUY',
        action: 'BUY',
        brokerOrderId: null,
        timestamp: '2026-12-20T09:34:00.000Z',
        reason: 'unknown_order_outcome'
      },
      {
        id: 'chk-6',
        provider: 'ibkr',
        maskedAccountSuffix: '****4421',
        symbol: 'META',
        side: 'SELL',
        action: 'SELL',
        brokerOrderId: null,
        timestamp: '2026-12-20T09:35:00.000Z',
        reason: 'unknown_order_outcome'
      },
      {
        id: 'chk-7',
        provider: 'ibkr',
        maskedAccountSuffix: '****4421',
        symbol: 'GOOG',
        side: 'BUY',
        action: 'CANCEL',
        brokerOrderId: null,
        timestamp: '2026-12-20T09:36:00.000Z',
        reason: 'unknown_order_outcome'
      }
    ]

    for (const locale of ['zh-CN', 'en'] as const) {
      setLocale(locale)
      applyStoreState({
        security: { ...UNLOCKED_SEC, privacyBlur: false },
        overview: {
          ...useAppStore.getInitialState().overview,
          baseCurrency: 'CNY',
          displayCurrency: 'CNY',
          displayFxRateMicros: 1_000_000,
          displayFxMissing: false
        } as never,
        brokerLiveConfig: makeBrokerConfig({
          liveTradingBetaEnabled: true,
          readOnlyLock: true,
          pendingOrderChecks: allSevenChecks
        }),
        brokerLiveSnapshot: makeBrokerSnapshot(),
        positions: [makePosition()]
      })

      const unmaskedBanner = renderToStaticMarkup(React.createElement(PendingOrderCheckBanner))
      expect(unmaskedBanner).toContain('data-testid="pending-order-check-banner"')
      expect(unmaskedBanner).toContain('data-testid="pending-order-check-view-btn"')
      // ALL 7 pending checks rendered (never sliced to 5!) with individual confirm buttons
      for (const chk of allSevenChecks) {
        expect(unmaskedBanner).toContain(`data-testid="pending-order-check-row-${chk.id}"`)
        expect(unmaskedBanner).toContain(`data-testid="pending-order-check-confirm-${chk.id}"`)
      }
      // Localized action labels cover BUY / SELL / CANCEL (with side) / REPLACE (with side)
      if (locale === 'zh-CN') {
        expect(unmaskedBanner).toContain(`买入 BUY${PRIVACY_CANARY}`)
        expect(unmaskedBanner).toContain('卖出 MSFT')
        expect(unmaskedBanner).toContain('撤单（买入） NVDA')
        expect(unmaskedBanner).toContain('改单（卖出） TSLA')
      } else {
        expect(unmaskedBanner).toContain(`Buy BUY${PRIVACY_CANARY}`)
        expect(unmaskedBanner).toContain('Sell MSFT')
        expect(unmaskedBanner).toContain('Cancel (Buy) NVDA')
        expect(unmaskedBanner).toContain('Replace (Sell) TSLA')
        expect(unmaskedBanner).not.toMatch(HAN_RE)
      }

      // Outer HoldingsView shows 1 banner on positions tab; on broker_live tab shows ONLY 1 banner (no duplicate!)
      const holdingsPosHtml = renderToStaticMarkup(React.createElement(HoldingsView))
      expect((holdingsPosHtml.match(/data-testid="pending-order-check-banner"/g) ?? []).length).toBe(1)

      applyStoreState({
        pendingViewTab: { view: 'holdings', tab: 'broker_live' }
      })
      const holdingsBrokerTabHtml = renderToStaticMarkup(React.createElement(HoldingsView))
      expect((holdingsBrokerTabHtml.match(/data-testid="pending-order-check-banner"/g) ?? []).length).toBe(1)
      applyStoreState({ pendingViewTab: null })

      // Privacy blur ON: zero canary leak, confirm buttons disabled, privacy hint visible
      applyStoreState({ security: { ...UNLOCKED_SEC, privacyBlur: true } })
      const maskedBanner = renderToStaticMarkup(React.createElement(PendingOrderCheckBanner))
      expect(maskedBanner).toContain('data-testid="pending-order-check-banner"')
      expect(maskedBanner).toContain('data-testid="pending-order-check-privacy-hint"')
      expect(maskedBanner).toContain('data-testid="pending-order-check-confirm-masked-0"')
      expect(maskedBanner).toMatch(/data-testid="pending-order-check-confirm-masked-0"[^>]*disabled=""/)
      expect(maskedBanner).toContain('••••••')
      expect(maskedBanner).not.toContain(PRIVACY_CANARY)
      expect(maskedBanner).not.toContain('83625')
      expect(maskedBanner).not.toContain('NVDA')
      expect(maskedBanner).not.toContain('TSLA')
    }

    // Verify BrokerTradeApprovalModal never passes receipt.symbol into unverified_reconcile_required toasts
    const approvalModalSrc = fs.readFileSync(
      path.resolve(__dirname, '../../src/renderer/components/v191/BrokerTradeApprovalModal.tsx'),
      'utf8'
    )
    expect(approvalModalSrc).not.toContain('reconcileRequiredToast')
    expect(
      (approvalModalSrc.match(/lab11\.pendingCheck\.reconcileToastGeneric/g) ?? []).length
    ).toBe(2)

    // Verify HoldingsView triggers getBrokerLiveConfig() on mount/profile/ledger change
    const holdingsSrc = fs.readFileSync(
      path.resolve(__dirname, '../../src/renderer/views/HoldingsView.tsx'),
      'utf8'
    )
    expect(holdingsSrc).toContain('void getBrokerLiveConfig()')
  })

  it('3. [P2] formats clean quote freshness labels (never arbitrarily labeling 24-72h as Prev close without explicit priceKind) and renders missing-price jump', () => {
    const nowMs = Date.parse('2026-12-20T10:00:00.000Z')
    expect(formatCleanQuoteSourceName('yahoo_finance', 'zh-CN')).toBe('Yahoo')
    expect(formatCleanQuoteSourceName('tencent', 'zh-CN')).toBe('腾讯行情')
    expect(formatCleanQuoteSourceName('tencent', 'en')).toBe('Tencent')
    expect(formatCleanQuoteSourceName('eastmoney', 'en')).toBe('EastMoney')

    const recentZh = formatQuoteFreshnessLabel(
      { source: 'yahoo', asOfIso: '2026-12-20T09:57:00.000Z' },
      'zh-CN',
      nowMs
    )
    expect(recentZh.kind).toBe('recent')
    expect(recentZh.combinedLabel).toBe('Yahoo · 3 分钟前')

    const recentEn = formatQuoteFreshnessLabel(
      { source: 'yahoo', asOfIso: '2026-12-20T09:57:00.000Z' },
      'en',
      nowMs
    )
    expect(recentEn.kind).toBe('recent')
    expect(recentEn.combinedLabel).toBe('Yahoo · 3m ago')

    // 37h aged quote WITHOUT explicit priceKind MUST return last_available (NEVER Prev close!)
    const agedWithoutKindZh = formatQuoteFreshnessLabel(
      { source: 'stooq', asOfIso: '2026-12-18T21:00:00.000Z' },
      'zh-CN',
      nowMs
    )
    expect(agedWithoutKindZh.kind).toBe('last_available')
    expect(agedWithoutKindZh.combinedLabel).toBe('Stooq · 上次可用')

    // Explicit prev_close / eod priceKind returns Prev close / 上次收盘
    const explicitPrevCloseZh = formatQuoteFreshnessLabel(
      { source: 'stooq', asOfIso: '2026-12-18T21:00:00.000Z', priceKind: 'prev_close' },
      'zh-CN',
      nowMs
    )
    expect(explicitPrevCloseZh.kind).toBe('prev_close')
    expect(explicitPrevCloseZh.combinedLabel).toBe('Stooq · 上次收盘')

    const explicitEodEn = formatQuoteFreshnessLabel(
      { source: 'eastmoney', asOfIso: '2026-12-19T15:00:00.000Z', priceKind: 'eod' },
      'en',
      nowMs
    )
    expect(explicitEodEn.kind).toBe('prev_close')
    expect(explicitEodEn.combinedLabel).toBe('EastMoney · Prev close')

    const manualEn = formatQuoteFreshnessLabel(
      { source: 'manual', isManualOverride: true, asOfIso: '2026-12-20T09:59:00.000Z' },
      'en',
      nowMs
    )
    expect(manualEn.kind).toBe('manual')
    expect(manualEn.combinedLabel).toBe('Manual')

    for (const label of [
      recentZh.combinedLabel,
      recentEn.combinedLabel,
      agedWithoutKindZh.combinedLabel,
      explicitPrevCloseZh.combinedLabel,
      explicitEodEn.combinedLabel,
      manualEn.combinedLabel
    ]) {
      expect(label).not.toMatch(/免费数据源|公网免费源|free public source/i)
    }

    for (const locale of ['zh-CN', 'en'] as const) {
      setLocale(locale)
      applyStoreState({
        security: UNLOCKED_SEC,
        accounts: [
          {
            id: 'acc-1',
            name: 'Main Brokerage',
            institution: 'IBKR',
            accountType: 'broker',
            defaultCurrency: 'USD',
            isLiquidCash: true,
            includeInInvestment: true,
            groupId: 'grp-1',
            notes: null,
            archived: false
          }
        ],
        overview: {
          baseCurrency: 'CNY',
          displayCurrency: 'CNY',
          displayFxRateMicros: 1_000_000,
          displayFxMissing: false,
          asOfDate: '2026-12-20',
          totalAssetsBaseMinor: 1584000,
          totalLiabilitiesBaseMinor: 0,
          netWorthBaseMinor: 1584000,
          cashTotalBaseMinor: 0,
          cashFrozenBaseMinor: 0,
          cashAvailableBaseMinor: 0,
          creditCardDebtBaseMinor: 0,
          otherLiabilitiesBaseMinor: 0,
          dailyChangeBaseMinor: 12000,
          dailyChangeRatio: 0.008,
          attribution: {
            pricePnlBaseMinor: 144000,
            fxPnlBaseMinor: 0,
            dividendBaseMinor: 0,
            interestBaseMinor: 0,
            uncapitalizedFeeBaseMinor: 0,
            totalNetPnlBaseMinor: 144000
          },
          xirr: { status: 'ok', rate: 0.124 },
          twr: {
            points: [],
            cumulativeTwr: 0.072,
            maxDrawdown: -0.015,
            hasBreaks: false
          },
          assetClassBreakdown: [],
          currencyExposure: []
        } as never,
        positions: [
          makePosition({ missingPrice: false, priceSource: 'yahoo' }),
          makePosition({
            assetId: 'asset-miss',
            asset: {
              ...makePosition().asset,
              id: 'asset-miss',
              symbol: 'MISS1',
              name: 'Missing Quote Asset'
            },
            missingPrice: true,
            marketPriceScaled: null,
            marketValueMinor: null,
            marketValueBaseMinor: null
          })
        ]
      })
      const ovHtml = renderToStaticMarkup(React.createElement(OverviewView))
      expect(ovHtml).toContain('data-testid="overview-missing-prices-btn"')
      expect(ovHtml).toContain(locale === 'zh-CN' ? '查看缺价持仓 (1)' : 'View missing prices (1)')
      expect(ovHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(ovHtml).not.toMatch(HAN_RE)

      const holdHtml = renderToStaticMarkup(React.createElement(HoldingsView))
      expect(holdHtml).toContain('data-testid="holding-quote-freshness-AAPL"')

      applyStoreState({ positions: [makePosition({ missingPrice: false })] })
      const ovCleanHtml = renderToStaticMarkup(React.createElement(OverviewView))
      expect(ovCleanHtml).not.toContain('data-testid="overview-missing-prices-btn"')
    }
  })

  it('4. [P2] renders per-destination sync progress rows cleanly (no Retry on listener-only LAN, respects explicit empty destinations, no per-row global conflicts, privacy masking)', () => {
    const destinations = [
      {
        id: 'google_drive',
        transportId: 'google_drive' as const,
        label: `Google Drive ${PRIVACY_CANARY}`,
        lastSyncedAt: '2026-12-20T09:15:00.000Z',
        pendingUploadCount: 3,
        status: 'pending' as const,
        canRetry: true
      },
      {
        id: 'tailscale',
        transportId: 'tailscale' as const,
        label: 'Android Pixel (Tailscale)',
        lastSyncedAt: null,
        pendingUploadCount: null,
        status: 'not_synced' as const,
        canRetry: true
      },
      {
        id: 'lan',
        transportId: 'lan' as const,
        label: 'LAN (192.168.1.10:37421)',
        lastSyncedAt: null,
        pendingUploadCount: null,
        status: 'listening' as const,
        canRetry: false
      }
    ]

    for (const locale of ['zh-CN', 'en'] as const) {
      setLocale(locale)
      applyStoreState({ security: { ...UNLOCKED_SEC, privacyBlur: false } })
      const html = renderToStaticMarkup(
        React.createElement(SyncCenterSection, {
          destinationsOverride: destinations,
          openConflictCountOverride: 2
        })
      )
      expect(html).toContain('data-testid="sync-destinations-progress-list"')
      expect(html).toContain('data-testid="sync-destination-row-google_drive"')
      expect(html).toContain('data-testid="sync-destination-row-tailscale"')
      expect(html).toContain('data-testid="sync-destination-row-lan"')
      expect(html).toContain('data-testid="sync-destination-retry-google_drive"')
      expect(html).toContain('data-testid="sync-destination-retry-tailscale"')
      // Listener-only LAN MUST NOT expose a failing outbound Retry button
      expect(html).not.toContain('data-testid="sync-destination-retry-lan"')
      // Global conflicts stay in top header only (NOT duplicated onto destination rows)
      expect(html).not.toContain(locale === 'zh-CN' ? '待处理冲突' : 'conflict(s)')
      expect(html).toContain(PRIVACY_CANARY)
      expect(html).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(html).not.toMatch(HAN_RE)

      // Explicit empty destinations=[] renders empty state cleanly
      const emptyHtml = renderToStaticMarkup(
        React.createElement(SyncCenterSection, { destinationsOverride: [] })
      )
      expect(emptyHtml).toContain('data-testid="sync-destinations-empty"')

      // Privacy blur ON masks destination label canary
      applyStoreState({ security: { ...UNLOCKED_SEC, privacyBlur: true } })
      const maskedHtml = renderToStaticMarkup(
        React.createElement(SyncCenterSection, { destinationsOverride: destinations })
      )
      expect(maskedHtml).toContain('data-testid="sync-destinations-progress-list"')
      expect(maskedHtml).not.toContain(PRIVACY_CANARY)
    }
  })

  it('5. [P2] isolates standalone Updates page, renders dismissible Sidebar badge, and reflects neutral External Assistant Access + write warning in Simple mode', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      setLocale(locale)
      applyStoreState({
        security: UNLOCKED_SEC,
        uiExperienceMode: 'simple',
        appUpdateState: makeUpdateState(true),
        mcpStatus: {
          enabled: true,
          accessMode: 'full_control',
          killSwitchActive: false,
          permissionEpoch: 3,
          blockedByLockCount: 0,
          runningHttp: false,
          httpUrl: null
        } as never
      })

      const simpleSettingsHtml = renderToStaticMarkup(React.createElement(SettingsView))
      expect(simpleSettingsHtml).toContain('data-testid="settings-nav-updates"')
      expect(simpleSettingsHtml).toContain('data-testid="settings-group-updates"')
      expect(simpleSettingsHtml).toContain('data-testid="settings-app-updater-section"')
      expect(simpleSettingsHtml).toContain('data-testid="updater-view-release-btn"')
      expect(simpleSettingsHtml).toContain('data-testid="settings-group-agent"')
      // Visible write-permission warning even when collapsed in Simple mode!
      expect(simpleSettingsHtml).toContain('data-testid="developer-mcp-folded-card"')
      expect(simpleSettingsHtml).toContain('data-testid="developer-mcp-folded-write-warning"')

      const updatesIdx = simpleSettingsHtml.indexOf('data-testid="settings-group-updates"')
      const updaterSectionIdx = simpleSettingsHtml.indexOf('data-testid="settings-app-updater-section"')
      const agentIdx = simpleSettingsHtml.indexOf('data-testid="settings-group-agent"')
      expect(updatesIdx).toBeGreaterThan(-1)
      expect(updaterSectionIdx).toBeGreaterThan(updatesIdx)
      expect(agentIdx).toBeGreaterThan(updaterSectionIdx)
      expect(simpleSettingsHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') {
        const updatesSlice = simpleSettingsHtml.slice(updatesIdx, agentIdx)
        expect(updatesSlice).not.toMatch(HAN_RE)
      }

      // Pro mode: neutral heading + write-enabled accessMode badge (NEVER falsely says "Read-Only")
      applyStoreState({ uiExperienceMode: 'pro' })
      const proSettingsHtml = renderToStaticMarkup(React.createElement(SettingsView))
      expect(proSettingsHtml).toContain('data-testid="developer-mcp-pro-panel"')
      expect(proSettingsHtml).toContain(
        locale === 'zh-CN'
          ? '外部助手权限（分域权限开关与调用活动日志）'
          : 'External Assistant Access (Scoped Permissions &amp; Activity Log)'
      )
      expect(proSettingsHtml).toContain(
        locale === 'zh-CN' ? '当前模式：已开启受控写入权限' : 'Mode: Write-enabled (Full Control)'
      )

      const sidebarWithUpdate = renderToStaticMarkup(React.createElement(Sidebar))
      expect(sidebarWithUpdate).toContain('data-testid="sidebar-settings-update-badge"')
      expect(sidebarWithUpdate).toContain('data-testid="sidebar-settings-update-dismiss"')
      expect(sidebarWithUpdate).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(sidebarWithUpdate).not.toMatch(HAN_RE)

      applyStoreState({ appUpdateState: makeUpdateState(false) })
      const sidebarNoUpdate = renderToStaticMarkup(React.createElement(Sidebar))
      expect(sidebarNoUpdate).not.toContain('data-testid="sidebar-settings-update-badge"')
    }
  })

  it('6. [P2] verifies BrokerLiveHubPanel disables unlock on pending checks, quoteFreshness maps okx_v5/omits unknown IDs & uses real priceType/isStale in Holdings/Overview, and SyncCenter handles reauth_required cleanly', () => {
    setLocale('en')

    // (a) BrokerLiveHubPanel: disables unlock controls when pendingOrderChecks.length > 0; ignores stale lastTradeExecutionReceipt when pendingOrderChecks is empty
    applyStoreState({
      security: UNLOCKED_SEC,
      brokerLiveConfig: makeBrokerConfig({
        liveTradingBetaEnabled: true,
        readOnlyLock: true,
        pendingOrderChecks: [
          {
            id: 'chk-r2-1',
            provider: 'ibkr',
            maskedAccountSuffix: '****1111',
            symbol: 'AAPL',
            side: 'BUY',
            action: 'BUY',
            brokerOrderId: null,
            timestamp: '2026-12-20T09:00:00.000Z',
            reason: 'unknown_order_outcome'
          }
        ]
      }),
      brokerLiveSnapshot: makeBrokerSnapshot()
    })
    const lockedWithPendingHtml = renderToStaticMarkup(React.createElement(BrokerLiveHubPanel))
    expect(lockedWithPendingHtml).toMatch(/data-testid="broker-header-unlock-btn"[^>]*disabled=""/)
    expect(lockedWithPendingHtml).toMatch(
      /data-testid="broker-toggle-readonly-lock-btn"[^>]*disabled=""/
    )

    applyStoreState({
      brokerLiveConfig: makeBrokerConfig({
        liveTradingBetaEnabled: true,
        readOnlyLock: true,
        pendingOrderChecks: []
      }),
      lastTradeExecutionReceipt: {
        approvalId: 'stale-1',
        status: 'unverified_reconcile_required',
        mode: 'real',
        provider: 'ibkr',
        accountId: 'U1088421',
        action: 'BUY',
        symbol: 'AAPL',
        brokerOrderId: null,
        brokerStatus: 'UNKNOWN',
        digest: 'abc',
        resolvedAt: '2026-12-20T09:00:00.000Z',
        message: 'stale',
        demoSimulated: false
      }
    })
    const clearedPendingHtml = renderToStaticMarkup(React.createElement(BrokerLiveHubPanel))
    expect(clearedPendingHtml).not.toMatch(/data-testid="broker-header-unlock-btn"[^>]*disabled=""/)

    // (b) quoteFreshness: built-in provider mapping, unknown raw ID omitted, zero "close" source-name heuristic, real priceType/isStale on HoldingsView & OverviewView
    const nowMs = Date.parse('2026-12-20T10:00:00.000Z')
    expect(formatCleanQuoteSourceName('okx_v5', 'en')).toBe('OKX')
    expect(formatCleanQuoteSourceName('binance_spot', 'en')).toBe('Binance')
    expect(formatCleanQuoteSourceName('coingecko', 'en')).toBe('CoinGecko')
    expect(formatCleanQuoteSourceName('unknown_internal_feed_v9', 'en')).toBeNull()

    const unknownRawRes = formatQuoteFreshnessLabel(
      { source: 'unknown_internal_feed_v9', asOfIso: '2026-12-20T09:57:00.000Z' },
      'en',
      nowMs
    )
    expect(unknownRawRes.combinedLabel).toBe('3m ago')
    expect(unknownRawRes.combinedLabel).not.toContain('unknown_internal_feed_v9')

    // Source name containing "close" WITHOUT priceType='close' MUST NOT be misclassified as Prev close
    applyStoreState({
      accounts: [
        {
          id: 'acc-1',
          name: 'Main Brokerage',
          institution: 'IBKR',
          accountType: 'broker',
          defaultCurrency: 'USD',
          isLiquidCash: true,
          includeInInvestment: true,
          groupId: 'grp-1',
          notes: null,
          archived: false
        }
      ],
      overview: {
        baseCurrency: 'CNY',
        displayCurrency: 'CNY',
        displayFxRateMicros: 1_000_000,
        displayFxMissing: false,
        asOfDate: '2026-12-20',
        totalAssetsBaseMinor: 1584000,
        totalLiabilitiesBaseMinor: 0,
        netWorthBaseMinor: 1584000,
        cashTotalBaseMinor: 0,
        cashFrozenBaseMinor: 0,
        cashAvailableBaseMinor: 0,
        creditCardDebtBaseMinor: 0,
        otherLiabilitiesBaseMinor: 0,
        dailyChangeBaseMinor: 12000,
        dailyChangeRatio: 0.008,
        attribution: {
          pricePnlBaseMinor: 144000,
          fxPnlBaseMinor: 0,
          dividendBaseMinor: 0,
          interestBaseMinor: 0,
          uncapitalizedFeeBaseMinor: 0,
          totalNetPnlBaseMinor: 144000
        },
        xirr: { status: 'ok', rate: 0.124 },
        twr: { points: [], cumulativeTwr: 0.072, maxDrawdown: -0.015, hasBreaks: false },
        assetClassBreakdown: [],
        currencyExposure: []
      } as never,
      positions: [
        makePosition({
          priceSource: 'okx_v5',
          priceType: 'spot',
          isStale: false,
          quoteAt: new Date(Date.now() - 2 * 60_000).toISOString()
        }),
        makePosition({
          assetId: 'asset-close',
          asset: { ...makePosition().asset, id: 'asset-close', symbol: 'EOD1', name: 'Close Asset' },
          priceSource: 'stooq',
          priceType: 'close',
          isStale: false,
          quoteAt: new Date(Date.now() - 2 * 60_000).toISOString()
        }),
        makePosition({
          assetId: 'asset-stale',
          asset: { ...makePosition().asset, id: 'asset-stale', symbol: 'STALE1', name: 'Stale Asset' },
          priceSource: 'yahoo_close_name',
          priceType: 'spot',
          isStale: true,
          quoteAt: new Date(Date.now() - 2 * 60_000).toISOString()
        })
      ]
    })
    const holdingsFreshHtml = renderToStaticMarkup(React.createElement(HoldingsView))
    expect(holdingsFreshHtml).toContain('OKX · ')
    expect(holdingsFreshHtml).not.toContain('okx_v5')
    expect(holdingsFreshHtml).toContain('Stooq · Prev close')
    expect(holdingsFreshHtml).toContain('Yahoo · Last available')

    // (c) SyncCenterSection: reauth_required destination hides Retry button
    const reauthHtml = renderToStaticMarkup(
      React.createElement(SyncCenterSection, {
        destinationsOverride: [
          {
            id: 'webdav',
            transportId: 'webdav',
            label: 'WebDAV (https://dav.example.com)',
            lastSyncedAt: null,
            pendingUploadCount: null,
            status: 'reauth_required',
            canRetry: false
          }
        ]
      })
    )
    expect(reauthHtml).toContain('data-testid="sync-destination-row-webdav"')
    expect(reauthHtml).toContain('Re-enter password')
    expect(reauthHtml).not.toContain('data-testid="sync-destination-retry-webdav"')

    // (d) SyncMirrorSection source includes webdavRemoteDir in computeWebdavDraftTargetKey
    const mirrorSrc = fs.readFileSync(
      path.resolve(__dirname, '../../src/renderer/components/settings/SyncMirrorSection.tsx'),
      'utf8'
    )
    expect(mirrorSrc).toContain('rawRemoteDir')
    expect(mirrorSrc).toMatch(/webdavRemoteDir\r?\n\s*\)/)
  })

  it('7. [P1] renders In-progress badge with disabled confirm for in-flight checks and prevents raw URL/canary 8362517 leak or 503 misclassification in sync toasts', () => {
    // (a) PendingOrderCheckBanner: inFlight=true shows In progress badge and disables confirm, while post-restart (inFlight=false) stays confirmable
    for (const locale of ['zh-CN', 'en'] as const) {
      setLocale(locale)
      applyStoreState({
        security: { ...UNLOCKED_SEC, privacyBlur: false },
        brokerLiveConfig: makeBrokerConfig({
          liveTradingBetaEnabled: true,
          readOnlyLock: true,
          pendingOrderChecks: [
            {
              id: 'chk-inflight-1',
              provider: 'ibkr',
              maskedAccountSuffix: '****1234',
              symbol: 'AAPL',
              side: 'BUY',
              action: 'BUY',
              brokerOrderId: null,
              timestamp: '2026-12-20T12:00:00.000Z',
              reason: 'in_flight_order_mutation',
              inFlight: true
            },
            {
              id: 'chk-recovered-2',
              provider: 'ibkr',
              maskedAccountSuffix: '****1234',
              symbol: 'MSFT',
              side: 'SELL',
              action: 'SELL',
              brokerOrderId: null,
              timestamp: '2026-12-20T11:55:00.000Z',
              reason: 'in_flight_order_mutation',
              inFlight: false
            }
          ]
        })
      })
      const bannerHtml = renderToStaticMarkup(React.createElement(PendingOrderCheckBanner))
      expect(bannerHtml).toContain('data-testid="pending-order-check-inflight-chk-inflight-1"')
      expect(bannerHtml).toContain(locale === 'zh-CN' ? '处理中' : 'In progress')
      expect(bannerHtml).toMatch(/data-testid="pending-order-check-confirm-chk-inflight-1"[^>]*disabled=""/)
      expect(bannerHtml).not.toContain('data-testid="pending-order-check-inflight-chk-recovered-2"')
      expect(bannerHtml).not.toMatch(/data-testid="pending-order-check-confirm-chk-recovered-2"[^>]*disabled=""/)
    }

    // (b) resolveSafeSyncErrorToast: NEVER leaks raw URLs/paths/canary 8362517 and NEVER treats "Service Unavailable" 503 as unconfigured!
    const fakeT = (key: string, opts?: Record<string, unknown>) =>
      opts?.status ? `${key}:${String(opts.status)}` : key

    const rawLeaky503 = resolveSafeSyncErrorToast(
      {
        error: 'IO_ERROR',
        message: `HTTP 503 Service Unavailable at https://alice_${PRIVACY_CANARY}@dav.example.com/vault_${PRIVACY_CANARY}`
      },
      'webdav',
      fakeT
    )
    expect(rawLeaky503.tone).toBe('danger')
    expect(rawLeaky503.title).toBe('lab11.syncProgress.toastSyncFailed')
    expect(rawLeaky503.title).not.toContain(PRIVACY_CANARY)
    expect(rawLeaky503.title).not.toContain('dav.example.com')
    expect(rawLeaky503.title).not.toContain('toastConfigureFirst')

    const structured503 = resolveSafeSyncErrorToast(
      { error: 'IO_ERROR', message: 'SYNC_ERR:HTTP_ERROR:503' },
      'webdav',
      fakeT
    )
    expect(structured503.tone).toBe('danger')
    expect(structured503.title).toBe('lab11.syncProgress.toastSyncHttpError:503')

    const structuredScopeMismatch = resolveSafeSyncErrorToast(
      { error: 'CONFLICT', message: 'SYNC_ERR:SCOPE_MISMATCH' },
      'webdav',
      fakeT
    )
    expect(structuredScopeMismatch.tone).toBe('danger')
    expect(structuredScopeMismatch.title).toBe('lab11.syncProgress.toastSyncScopeMismatch')

    const notFound = resolveSafeSyncErrorToast(
      { error: 'NOT_FOUND', message: 'SYNC_ERR:NOT_FOUND' },
      'webdav',
      fakeT
    )
    expect(notFound.tone).toBe('info')
    expect(notFound.title).toBe('lab11.syncProgress.toastConfigureFirst')
  })
})
