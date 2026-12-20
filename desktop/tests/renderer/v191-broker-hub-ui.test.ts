import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_IBKR_GATEWAY_BASE_URL,
  type AccountRecord,
  type BrokerLiveConfigSnapshot,
  type BrokerLiveExecutionReceipt,
  type BrokerLiveSnapshot,
  type BrokerOrderWhatIfPreview,
  type BrokerPendingTradeApproval,
  type BrokerSyncStatusSnapshot,
  type RequestLiveTradeApprovalResult,
  type SecurityStatus
} from '../../src/shared/types/domain'
import type { FolioApi } from '../../src/shared/types/ipc'
import { computeBrokerLiveAnalytics } from '../../src/shared/engine/brokerLiveAnalytics'
import { toScaledQty } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import {
  createAppStore,
  useAppStore
} from '../../src/renderer/stores/useAppStore'
import { BrokerLiveHubPanel } from '../../src/renderer/components/v191/BrokerLiveHubPanel'
import { BrokerTradeApprovalModal } from '../../src/renderer/components/v191/BrokerTradeApprovalModal'
import { BrokerSyncSection } from '../../src/renderer/components/settings/BrokerSyncSection'

const originalStoreInitial = { ...useAppStore.getInitialState() }
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /\p{Extended_Pictographic}/u
const UNRESOLVED_SLOT_RE = /\{\{[^}]*\}\}/
const PRIVACY_CANARY = '8362517'
const PRIVACY_CANARY_FORMATTED = '83,625.17'
const SECRET_NONCE = 'nonce_deadbeef_9f8e7d6c5b4a_8362517_never_render'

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

function setLocale(locale: 'zh-CN' | 'en'): void {
  applyStoreState({
    localeState: { preference: locale, resolvedLocale: locale, systemLocale: locale }
  })
  setRendererLocale(locale)
}

function setPrivacyBlur(privacyBlur: boolean): void {
  applyStoreState({
    security: { ...UNLOCKED_SEC, privacyBlur }
  })
}

function makeBrokerLiveConfig(withCanary = false): BrokerLiveConfigSnapshot {
  return {
    mode: 'demo',
    liveTradingBetaEnabled: true,
    ibkrFlexConfigured: true,
    ibkrFlexQueryId: withCanary ? PRIVACY_CANARY : '994210',
    ibkrGateway: {
      enabled: true,
      baseUrl: withCanary ? `https://127.0.0.1:5000/${PRIVACY_CANARY}` : DEFAULT_IBKR_GATEWAY_BASE_URL,
      allowSelfSignedLoopbackTls: true,
      defaultAccountId: withCanary ? `U${PRIVACY_CANARY}` : 'U1088421',
      lastConnectedAt: '2026-12-15T09:00:00.000Z',
      lastTickleAt: '2026-12-15T09:05:00.000Z',
      lastAuthState: 'authenticated',
      lastError: null
    },
    schwabConfigured: true,
    schwabTokenExpiresAt: '2026-12-15T12:00:00.000Z',
    schwabHasAccountHash: true,
    planAEnforced: true,
    approvalTtlSeconds: 90,
    providers: [
      {
        provider: 'ibkr',
        ibkrFlexConfigured: true,
        ibkrGatewayEnabled: true,
        ibkrGatewayBaseUrl: DEFAULT_IBKR_GATEWAY_BASE_URL,
        ibkrGatewayAuthState: 'authenticated',
        connected: true,
        liveTradingCapable: true,
        accountCount: 1,
        lastSyncedAt: '2026-12-15T09:10:00.000Z',
        lastError: null
      },
      {
        provider: 'schwab',
        schwabOAuthConfigured: true,
        schwabTokenExpiresAt: '2026-12-15T12:00:00.000Z',
        schwabHasAccountHash: true,
        connected: true,
        liveTradingCapable: true,
        accountCount: 1,
        lastSyncedAt: '2026-12-15T09:10:00.000Z',
        lastError: null
      }
    ]
  }
}

function makeBrokerLiveSnapshot(withCanary = false): BrokerLiveSnapshot {
  const ibkrAccountId = withCanary ? `U${PRIVACY_CANARY}` : 'U1088421'
  const schwabAccountId = withCanary ? `SCH${PRIVACY_CANARY}` : 'SCH-882410'

  const accounts: BrokerLiveSnapshot['accounts'] = [
    {
      provider: 'ibkr',
      accountId: ibkrAccountId,
      accountAlias: withCanary ? `IBKR Core ${PRIVACY_CANARY}` : 'IBKR Margin Core',
      accountType: 'MARGIN',
      currency: 'USD',
      netLiquidationMinor: withCanary ? 8362517 : 18500000,
      cashBalanceMinor: withCanary ? 8362517 : 2650000,
      buyingPowerMinor: withCanary ? 8362517 : 7400000,
      equityWithLoanMinor: withCanary ? 8362517 : 18100000,
      maintenanceMarginMinor: 4200000,
      initialMarginMinor: 4950000,
      excessLiquidityMinor: 13900000,
      unrealizedPnlMinor: withCanary ? 8362517 : 2145000,
      realizedPnlMinor: withCanary ? 8362517 : 485000,
      marginUtilizationPct: 26.8,
      updatedAt: '2026-12-15T09:10:00.000Z'
    },
    {
      provider: 'schwab',
      accountId: schwabAccountId,
      accountAlias: withCanary ? `Schwab One ${PRIVACY_CANARY}` : 'Schwab One Brokerage',
      accountType: 'MARGIN',
      currency: 'USD',
      netLiquidationMinor: 14200000,
      cashBalanceMinor: 1850000,
      buyingPowerMinor: 5200000,
      equityWithLoanMinor: 13800000,
      maintenanceMarginMinor: 2800000,
      initialMarginMinor: 3250000,
      excessLiquidityMinor: 11000000,
      unrealizedPnlMinor: 1420000,
      realizedPnlMinor: 210000,
      marginUtilizationPct: 22.9,
      updatedAt: '2026-12-15T09:10:00.000Z'
    }
  ]

  const positions: BrokerLiveSnapshot['positions'] = [
    {
      id: 'ibkr-aapl',
      provider: 'ibkr',
      accountId: ibkrAccountId,
      symbol: 'AAPL',
      conid: '265598',
      name: 'Apple Inc.',
      market: 'US',
      assetClass: 'equity_us',
      sector: 'Technology',
      currency: 'USD',
      quantity: 200,
      quantityScaled: toScaledQty('200'),
      avgCostPrice: 192.5,
      marketPrice: 228.4,
      marketValueMinor: withCanary ? 8362517 : 4568000,
      marketValueBaseMinor: withCanary ? 8362517 : 4568000,
      costBasisMinor: 3850000,
      costBasisBaseMinor: 3850000,
      unrealizedPnlMinor: withCanary ? 8362517 : 718000,
      unrealizedPnlBaseMinor: withCanary ? 8362517 : 718000,
      unrealizedPnlPct: 18.65,
      dayPnlMinor: 42000,
      weightPct: 14.0,
      isOption: false
    },
    {
      id: 'schwab-aapl',
      provider: 'schwab',
      accountId: schwabAccountId,
      symbol: 'AAPL',
      conid: null,
      name: 'Apple Inc.',
      market: 'US',
      assetClass: 'equity_us',
      sector: 'Technology',
      currency: 'USD',
      quantity: 120,
      quantityScaled: toScaledQty('120'),
      avgCostPrice: 204.0,
      marketPrice: 228.4,
      marketValueMinor: 2740800,
      marketValueBaseMinor: 2740800,
      costBasisMinor: 2448000,
      costBasisBaseMinor: 2448000,
      unrealizedPnlMinor: 292800,
      unrealizedPnlBaseMinor: 292800,
      unrealizedPnlPct: 11.96,
      dayPnlMinor: 25200,
      weightPct: 8.4,
      isOption: false
    },
    {
      id: 'schwab-voo',
      provider: 'schwab',
      accountId: schwabAccountId,
      symbol: 'VOO',
      conid: null,
      name: 'Vanguard S&P 500 ETF',
      market: 'US',
      assetClass: 'etf',
      sector: 'Broad Market',
      currency: 'USD',
      quantity: 140,
      quantityScaled: toScaledQty('140'),
      avgCostPrice: 468.0,
      marketPrice: 545.2,
      marketValueMinor: 7632800,
      marketValueBaseMinor: 7632800,
      costBasisMinor: 6552000,
      costBasisBaseMinor: 6552000,
      unrealizedPnlMinor: 1080800,
      unrealizedPnlBaseMinor: 1080800,
      unrealizedPnlPct: 16.5,
      dayPnlMinor: 51000,
      weightPct: 23.3,
      isOption: false
    }
  ]

  const optionPositions: BrokerLiveSnapshot['optionPositions'] = [
    {
      id: 'opt-nvda-1',
      provider: 'ibkr',
      accountId: ibkrAccountId,
      brokerSymbol: 'NVDA 20261220 C 145',
      underlyingSymbol: 'NVDA',
      putCall: 'CALL',
      side: 'SHORT',
      strike: 145,
      strikeMinor: 14500,
      expirationDate: '2026-12-20',
      dteDays: 5,
      dteBucket: '0_7d',
      contracts: 2,
      currency: 'USD',
      marketPrice: 3.15,
      marketValueMinor: withCanary ? 8362517 : -63000,
      marketValueBaseMinor: withCanary ? 8362517 : -63000,
      costBasisMinor: -84000,
      unrealizedPnlMinor: 21000,
      unrealizedPnlBaseMinor: 21000,
      delta: -0.34,
      gamma: -0.02,
      theta: 0.14,
      vega: -0.08,
      impliedVolatility: 46.2,
      strategyHint: 'covered_call'
    },
    {
      id: 'opt-aapl-2',
      provider: 'schwab',
      accountId: schwabAccountId,
      brokerSymbol: 'AAPL 20270116 P 210',
      underlyingSymbol: 'AAPL',
      putCall: 'PUT',
      side: 'SHORT',
      strike: 210,
      strikeMinor: 21000,
      expirationDate: '2027-01-16',
      dteDays: 32,
      dteBucket: '31_90d',
      contracts: 1,
      currency: 'USD',
      marketPrice: 4.1,
      marketValueMinor: -41000,
      marketValueBaseMinor: -41000,
      costBasisMinor: -52000,
      unrealizedPnlMinor: 11000,
      unrealizedPnlBaseMinor: 11000,
      delta: 0.28,
      gamma: -0.01,
      theta: 0.09,
      vega: -0.06,
      impliedVolatility: 28.4,
      strategyHint: 'cash_secured_put'
    }
  ]

  const workingOrders: BrokerLiveSnapshot['workingOrders'] = [
    {
      orderId: withCanary ? `ORD-${PRIVACY_CANARY}` : 'IBKR-W-401',
      provider: 'ibkr',
      accountId: ibkrAccountId,
      symbol: 'MSFT',
      conid: '272093',
      side: 'BUY',
      orderType: 'LMT',
      tif: 'DAY',
      quantity: 15,
      filledQuantity: 0,
      remainingQuantity: 15,
      limitPrice: 412.5,
      stopPrice: null,
      currency: 'USD',
      status: 'WORKING',
      submittedAt: '2026-12-15T08:45:00.000Z',
      updatedAt: '2026-12-15T08:45:00.000Z'
    }
  ]

  const analytics = computeBrokerLiveAnalytics({
    baseCurrency: 'USD',
    fxRatesToBase: { USD: 1 },
    accounts,
    positions,
    optionPositions,
    localPositions: [
      {
        symbol: 'AAPL',
        name: 'Apple Inc.',
        market: 'US',
        currency: 'USD',
        quantityScaled: toScaledQty('250'),
        marketValueBaseMinor: 5710000
      }
    ]
  })

  return {
    mode: 'demo',
    fetchedAt: '2026-12-15T09:10:00.000Z',
    baseCurrency: 'USD',
    fxRatesUsed: { USD: 1 },
    providerStatuses: makeBrokerLiveConfig(withCanary).providers,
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

function makeWhatIfPreview(withCanary = false): BrokerOrderWhatIfPreview {
  return {
    provider: 'ibkr',
    accountId: withCanary ? `U${PRIVACY_CANARY}` : 'U1088421',
    action: 'BUY',
    symbol: 'AAPL',
    side: 'BUY',
    quantity: 10,
    orderType: 'LMT',
    limitPrice: 215,
    stopPrice: null,
    tif: 'DAY',
    currency: 'USD',
    estimatedPrice: 215,
    estimatedAmountMinor: withCanary ? 8362517 : 215000,
    estimatedCommissionMinor: withCanary ? 8362517 : 100,
    estimatedTotalCostMinor: withCanary ? 8362517 : 215100,
    marginImpactMinor: withCanary ? 8362517 : 64500,
    equityWithLoanChangeMinor: -100,
    buyingPowerAfterMinor: withCanary ? 8362517 : 7184900,
    currentPositionWeightPct: 14.0,
    postTradePositionWeightPct: 15.1,
    weightDeltaPct: 1.1,
    warnings: withCanary ? [`Review allocation note ${PRIVACY_CANARY}`] : ['Demo simulation preview only'],
    previewedAt: '2026-12-15T09:11:00.000Z',
    mode: 'demo',
    source: 'demo_simulated'
  }
}

function makePendingApproval(
  overrides?: Partial<BrokerPendingTradeApproval>,
  withCanary = false
): BrokerPendingTradeApproval {
  const preview = makeWhatIfPreview(withCanary)
  return {
    approvalId: 'bta-demo-001',
    nonce: SECRET_NONCE,
    digest: 'a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556677889900aabbccddeeff',
    status: 'pending',
    source: 'mcp',
    mode: 'demo',
    intent: {
      provider: 'ibkr',
      accountId: preview.accountId,
      action: 'BUY',
      orderId: withCanary ? `ORD-${PRIVACY_CANARY}` : null,
      symbol: 'AAPL',
      side: 'BUY',
      quantity: 10,
      orderType: 'LMT',
      limitPrice: 215,
      stopPrice: null,
      tif: 'DAY',
      currency: 'USD',
      reason: withCanary ? `Rebalance order ${PRIVACY_CANARY}` : 'Rebalance AAPL core target'
    },
    preview,
    requestedAt: '2026-12-15T09:11:00.000Z',
    expiresAt: '2026-12-15T09:12:30.000Z',
    ttlSeconds: 90,
    ...overrides
  }
}

function makeSyncStatus(withCanary = false): BrokerSyncStatusSnapshot {
  return {
    safeStorageAvailable: true,
    providers: [
      {
        provider: 'ibkr',
        configured: true,
        supportsApiSync: true,
        targetAccountId: 'acc-ibkr',
        hasTokenOrSecret: true,
        ibkrQueryId: withCanary ? PRIVACY_CANARY : '994210',
        schwabAccountHash: null,
        schwabTokenExpiresAt: null,
        firstradeDropFolderPath: null,
        lastSyncedAt: '2026-12-15T08:00:00.000Z',
        lastSyncSummary: 'Synced 3 entries'
      },
      {
        provider: 'schwab',
        configured: true,
        supportsApiSync: true,
        targetAccountId: 'acc-schwab',
        hasTokenOrSecret: true,
        ibkrQueryId: null,
        schwabAccountHash: 'HASH-1234',
        schwabTokenExpiresAt: '2026-12-15T12:00:00.000Z',
        firstradeDropFolderPath: null,
        lastSyncedAt: '2026-12-15T08:00:00.000Z',
        lastSyncSummary: 'Synced 2 entries'
      },
      {
        provider: 'firstrade',
        configured: false,
        supportsApiSync: false,
        targetAccountId: null,
        hasTokenOrSecret: false,
        ibkrQueryId: null,
        schwabAccountHash: null,
        schwabTokenExpiresAt: null,
        firstradeDropFolderPath: null,
        lastSyncedAt: null,
        lastSyncSummary: null
      }
    ]
  }
}

function makeAccounts(): AccountRecord[] {
  return [
    {
      id: 'acc-ibkr',
      name: 'IBKR Margin',
      institution: 'Interactive Brokers',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-us',
      notes: null,
      archived: false
    },
    {
      id: 'acc-schwab',
      name: 'Schwab One',
      institution: 'Charles Schwab',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-us',
      notes: null,
      archived: false
    }
  ]
}

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial)
  setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
  vi.restoreAllMocks()
})

describe('v1.9.1 Broker Live Hub UI, Plan A Trade Approval Modal & IBKR Dual-Channel Setup', () => {
  for (const locale of ['zh-CN', 'en'] as const) {
    it(`renders BrokerLiveHubPanel (${locale}) with KPI strip, comparison/PnL/overlap/options/diff/orders sections and strict privacy canary ${PRIVACY_CANARY} masking`, () => {
      setLocale(locale)
      setPrivacyBlur(false)
      applyStoreState({
        activeProfile: 'demo',
        brokerLiveConfig: makeBrokerLiveConfig(true),
        brokerLiveSnapshot: makeBrokerLiveSnapshot(true),
        brokerOrderWhatIfPreview: makeWhatIfPreview(true)
      })

      const unmaskedHtml = renderToStaticMarkup(React.createElement(BrokerLiveHubPanel))

      // Core structure & analytics sections
      expect(unmaskedHtml).toContain('data-testid="broker-live-hub-panel"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-demo-badge"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-pill-ibkr-flex"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-pill-ibkr-portal"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-pill-schwab"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-kpi-strip"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-comparison-chart"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-donut-broker"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-donut-currency"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-donut-allocation"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-pnl-chart"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-overlap-table"')
      expect(unmaskedHtml).toContain('data-testid="broker-overlap-row-AAPL"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-holdings-table"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-options-panel"')
      expect(unmaskedHtml).toContain('data-testid="broker-options-dte-bucket-0_7d"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-diff-table"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-diff-row-AAPL"')
      expect(unmaskedHtml).toContain('data-testid="broker-live-orders-panel"')
      expect(unmaskedHtml).toContain('data-testid="broker-whatif-preview-card"')
      expect(unmaskedHtml).toContain('data-testid="broker-whatif-btn"')
      expect(unmaskedHtml).toContain('data-testid="broker-submit-approval-btn"')

      // Unmasked canary is genuinely present before privacy blur
      expect(unmaskedHtml).toContain(PRIVACY_CANARY_FORMATTED)
      expect(unmaskedHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(unmaskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') {
        expect(unmaskedHtml).not.toMatch(HAN_RE)
      }

      // Privacy blur ON: ZERO canary digits or formatted amounts may leak into rendered DOM
      setPrivacyBlur(true)
      const maskedHtml = renderToStaticMarkup(React.createElement(BrokerLiveHubPanel))
      expect(maskedHtml).toContain('••••••')
      expect(maskedHtml).not.toContain(PRIVACY_CANARY)
      expect(maskedHtml).not.toContain(PRIVACY_CANARY_FORMATTED)
      expect(maskedHtml).not.toContain('83625')
      expect(maskedHtml).not.toContain(`U${PRIVACY_CANARY}`)
      expect(maskedHtml).not.toContain(`SCH${PRIVACY_CANARY}`)
    })
  }

  for (const locale of ['zh-CN', 'en'] as const) {
    it(`renders BrokerTradeApprovalModal (${locale}) with Plan A details, disabled confirm button until checked, zero nonce in DOM, and privacy canary masking`, () => {
      setLocale(locale)
      setPrivacyBlur(false)
      const pending = makePendingApproval(undefined, true)
      applyStoreState({
        pendingTradeApprovals: [pending]
      })

      const fixedNow = Date.parse('2026-12-15T09:11:30.000Z')
      const html = renderToStaticMarkup(
        React.createElement(BrokerTradeApprovalModal, { nowMs: fixedNow })
      )

      expect(html).toContain('data-testid="broker-trade-approval-modal"')
      expect(html).toContain('data-testid="broker-approval-origin-badge"')
      expect(html).toContain('data-testid="broker-approval-countdown"')
      expect(html).toContain('data-testid="broker-approval-checkbox"')
      expect(html).toContain('data-testid="broker-approval-confirm-btn"')
      expect(html).toContain('data-testid="broker-approval-reject-btn"')
      expect(html).toContain('AAPL')
      expect(html).toContain('60') // 60s countdown remaining

      // Confirm button MUST start disabled while checkbox is unchecked; reject button stays enabled
      expect(html).toMatch(/data-testid="broker-approval-confirm-btn"[^>]*disabled=""/)
      expect(html).not.toMatch(/data-testid="broker-approval-checkbox"[^>]*checked=""/)
      expect(html).not.toMatch(/data-testid="broker-approval-reject-btn"[^>]*disabled=""/)

      // Security invariant: ZERO exposure of approval nonce anywhere in rendered DOM!
      expect(html).not.toContain(SECRET_NONCE)
      expect(html).not.toContain('nonce_deadbeef')

      // Bilingual hygiene
      expect(html).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(html).not.toMatch(EMOJI_RE)
      if (locale === 'en') {
        expect(html).not.toMatch(HAN_RE)
      }

      // Expired state keeps checkbox & confirm button disabled
      const expiredHtml = renderToStaticMarkup(
        React.createElement(BrokerTradeApprovalModal, {
          nowMs: Date.parse('2026-12-15T09:13:00.000Z')
        })
      )
      expect(expiredHtml).toMatch(/data-testid="broker-approval-checkbox"[^>]*disabled=""/)
      expect(expiredHtml).toMatch(/data-testid="broker-approval-confirm-btn"[^>]*disabled=""/)
      expect(expiredHtml).not.toContain(SECRET_NONCE)

      // Privacy blur masks account ID, order ID, estimated amount, commission, margin, reason & warnings
      setPrivacyBlur(true)
      const maskedHtml = renderToStaticMarkup(
        React.createElement(BrokerTradeApprovalModal, { nowMs: fixedNow })
      )
      expect(maskedHtml).toContain('••••••')
      expect(maskedHtml).not.toContain(PRIVACY_CANARY)
      expect(maskedHtml).not.toContain(PRIVACY_CANARY_FORMATTED)
      expect(maskedHtml).not.toContain(SECRET_NONCE)
    })
  }

  it('enforces Plan A checkbox unlock contract & completes approve/reject store flows cleanly', async () => {
    // Source-level contract check on BrokerTradeApprovalModal confirm gating
    const modalSource = fs.readFileSync(
      path.resolve(__dirname, '../../src/renderer/components/v191/BrokerTradeApprovalModal.tsx'),
      'utf8'
    )
    expect(modalSource).toContain("if (decision === 'approve' && (!humanConfirmed || isExpired || blockedByPrivacyMask)) return")
    expect(modalSource).toContain('disabled={!humanConfirmed || isResolving || isExpired || blockedByPrivacyMask}')
    expect(modalSource).toContain('humanConfirmedCheckbox: decision === \'approve\' ? humanConfirmed : false')

    const pendingApprove = makePendingApproval({ approvalId: 'bta-approve-1' })
    const pendingReject = makePendingApproval({ approvalId: 'bta-reject-2', source: 'ui' })

    const approveReceipt: BrokerLiveExecutionReceipt = {
      approvalId: 'bta-approve-1',
      status: 'approved_demo_simulated',
      mode: 'demo',
      provider: 'ibkr',
      accountId: 'U1088421',
      action: 'BUY',
      symbol: 'AAPL',
      brokerOrderId: 'DEMO-IBKR-1001',
      brokerStatus: 'DEMO_SIMULATED',
      digest: pendingApprove.digest,
      resolvedAt: '2026-12-15T09:11:45.000Z',
      message: 'Demo simulated order complete',
      demoSimulated: true
    }

    const rejectReceipt: BrokerLiveExecutionReceipt = {
      approvalId: 'bta-reject-2',
      status: 'rejected',
      mode: 'demo',
      provider: 'ibkr',
      accountId: 'U1088421',
      action: 'BUY',
      symbol: 'AAPL',
      brokerOrderId: null,
      brokerStatus: 'REJECTED',
      digest: pendingReject.digest,
      resolvedAt: '2026-12-15T09:11:50.000Z',
      message: 'Rejected by user',
      demoSimulated: true
    }

    const requestResult: RequestLiveTradeApprovalResult = {
      status: 'pending_human_confirmation',
      approvalId: pendingApprove.approvalId,
      digest: pendingApprove.digest,
      source: 'ui',
      mode: 'demo',
      requestedAt: pendingApprove.requestedAt,
      expiresAt: pendingApprove.expiresAt,
      ttlSeconds: 90,
      intent: pendingApprove.intent,
      preview: pendingApprove.preview,
      message: 'Awaiting Plan A confirmation'
    }

    const resolveLiveTradeApproval = vi.fn(async (input: { approvalId: string; decision: 'approve' | 'reject' }) => ({
      ok: true as const,
      data: input.decision === 'approve' ? approveReceipt : rejectReceipt
    }))
    const listPendingTradeApprovals = vi.fn(async () => ({
      ok: true as const,
      data: [pendingApprove]
    }))
    const listBrokerLiveAudit = vi.fn(async () => ({ ok: true as const, data: [] }))
    const getBrokerLiveSnapshot = vi.fn(async () => ({
      ok: true as const,
      data: makeBrokerLiveSnapshot(false)
    }))
    const requestLiveTradeApproval = vi.fn(async () => ({
      ok: true as const,
      data: requestResult
    }))

    const mockApi = {
      requestLiveTradeApproval,
      resolveLiveTradeApproval,
      listPendingTradeApprovals,
      listBrokerLiveAudit,
      getBrokerLiveSnapshot
    } as unknown as FolioApi

    const store = createAppStore(() => mockApi)
    store.setState({ security: UNLOCKED_SEC })

    // 1. Request approval -> fetches pending queue -> approve removes from queue & updates receipt
    const reqRes = await store.getState().requestLiveTradeApproval(
      {
        provider: 'ibkr',
        accountId: 'U1088421',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 10,
        orderType: 'LMT',
        limitPrice: 215,
        tif: 'DAY'
      },
      'ui'
    )
    expect(reqRes?.ok).toBe(true)
    await Promise.resolve()
    expect(store.getState().pendingTradeApprovals).toHaveLength(1)

    const approveRes = await store.getState().resolveLiveTradeApproval({
      approvalId: pendingApprove.approvalId,
      nonce: pendingApprove.nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true,
      expectedDigest: pendingApprove.digest
    })
    expect(approveRes?.ok).toBe(true)
    expect(resolveLiveTradeApproval).toHaveBeenCalledWith({
      approvalId: pendingApprove.approvalId,
      nonce: pendingApprove.nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true,
      expectedDigest: pendingApprove.digest
    })
    expect(store.getState().pendingTradeApprovals).toHaveLength(0)
    expect(store.getState().lastTradeExecutionReceipt?.status).toBe('approved_demo_simulated')

    // 2. Push second pending approval -> reject removes from queue & records rejected receipt
    store.getState().pushPendingTradeApproval(pendingReject)
    expect(store.getState().pendingTradeApprovals).toHaveLength(1)

    const rejectRes = await store.getState().resolveLiveTradeApproval({
      approvalId: pendingReject.approvalId,
      nonce: pendingReject.nonce,
      decision: 'reject',
      humanConfirmedCheckbox: false,
      expectedDigest: pendingReject.digest
    })
    expect(rejectRes?.ok).toBe(true)
    expect(store.getState().pendingTradeApprovals).toHaveLength(0)
    expect(store.getState().lastTradeExecutionReceipt?.status).toBe('rejected')

    // When pendingTradeApprovals is empty, BrokerTradeApprovalModal renders null (closed cleanly)
    applyStoreState({ pendingTradeApprovals: [] })
    expect(renderToStaticMarkup(React.createElement(BrokerTradeApprovalModal))).toBe('')
  })

  for (const locale of ['zh-CN', 'en'] as const) {
    it(`renders BrokerSyncSection IBKR Dual-Channel Client Portal config (${locale}) with privacy masking`, () => {
      setLocale(locale)
      setPrivacyBlur(false)
      applyStoreState({
        accounts: makeAccounts(),
        brokerSyncStatus: makeSyncStatus(true),
        brokerLiveConfig: makeBrokerLiveConfig(true)
      })

      const unmaskedHtml = renderToStaticMarkup(
        React.createElement(BrokerSyncSection, { initialProvider: 'ibkr' })
      )

      expect(unmaskedHtml).toContain('data-testid="broker-sync-section"')
      expect(unmaskedHtml).toContain('data-testid="broker-open-live-hub-btn"')
      expect(unmaskedHtml).toContain('data-testid="broker-ibkr-dual-channel-guide"')
      expect(unmaskedHtml).toContain('data-testid="broker-ibkr-gateway-config"')
      expect(unmaskedHtml).toContain('data-testid="broker-ibkr-open-live-hub-btn"')
      expect(unmaskedHtml).toContain('data-testid="broker-ibkr-gateway-url-input"')
      expect(unmaskedHtml).toContain('data-testid="broker-ibkr-gateway-account-input"')
      expect(unmaskedHtml).toContain('data-testid="broker-ibkr-gateway-enabled-toggle"')
      expect(unmaskedHtml).toContain('data-testid="broker-ibkr-gateway-tls-toggle"')
      expect(unmaskedHtml).toContain('data-testid="broker-ibkr-gateway-save-btn"')
      expect(unmaskedHtml).toContain('data-testid="broker-ibkr-gateway-test-btn"')
      expect(unmaskedHtml).toContain('data-testid="broker-ibkr-gateway-tickle-btn"')
      expect(unmaskedHtml).toContain(`U${PRIVACY_CANARY}`)
      expect(unmaskedHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(unmaskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') {
        expect(unmaskedHtml).not.toMatch(HAN_RE)
      }

      // Privacy blur ON hides raw gateway URL & default account ID behind masked placeholders
      setPrivacyBlur(true)
      const maskedHtml = renderToStaticMarkup(
        React.createElement(BrokerSyncSection, { initialProvider: 'ibkr' })
      )
      expect(maskedHtml).toContain('data-testid="broker-ibkr-gateway-url-masked"')
      expect(maskedHtml).toContain('data-testid="broker-ibkr-gateway-account-masked"')
      expect(maskedHtml).not.toContain(PRIVACY_CANARY)
    })
  }
})
