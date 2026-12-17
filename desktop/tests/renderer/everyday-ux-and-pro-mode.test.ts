import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Sidebar } from '../../src/renderer/components/layout/Sidebar'
import { TitleBar } from '../../src/renderer/components/layout/TitleBar'
import { WorkspaceContextHeader } from '../../src/renderer/components/layout/WorkspaceContextHeader'
import { OnboardingWizard, shouldShowOnboardingWizard } from '../../src/renderer/components/onboarding/OnboardingWizard'
import { OverlapCalibrationModal } from '../../src/renderer/components/onboarding/OverlapCalibrationModal'
import {
  detectOpeningSnapshotOverlap,
  evaluateXirrDisplayEligibility
} from '../../src/renderer/components/onboarding/overlapCalibration'
import {
  TrackingModeCards,
  recommendTrackingModeForAccountType
} from '../../src/renderer/components/onboarding/TrackingModeCards'
import { AccountModal } from '../../src/renderer/components/modals/AccountModal'
import {
  HEALTH_CENTER_11_CHECKLIST_META,
  HealthCenterModal
} from '../../src/renderer/components/v195/HealthCenterModal'
import { SyncCenterSection } from '../../src/renderer/components/settings/SyncCenterSection'
import {
  BYO_MIGRATION_STEPS,
  GoogleDriveByoModal
} from '../../src/renderer/components/settings/GoogleDriveByoModal'
import { TailscalePairingModal } from '../../src/renderer/components/settings/TailscalePairingModal'
import { ConflictCenterModal } from '../../src/renderer/components/settings/ConflictCenterModal'
import { ReturnsView } from '../../src/renderer/views/ReturnsView'
import { PlanView } from '../../src/renderer/views/PlanView'
import { SettingsView } from '../../src/renderer/views/SettingsView'
import { useAppStore } from '../../src/renderer/stores/useAppStore'

const PRIVACY_CANARY = '8362517'
const PRIVACY_CANARY_FORMATTED = '83,625.17'
const originalStoreInitial = { ...useAppStore.getInitialState() }

function resetStoreForRender(overrides?: Partial<ReturnType<typeof useAppStore.getState>>) {
  const nextState = {
    ...originalStoreInitial,
    activeView: 'overview' as const,
    uiExperienceMode: 'simple' as const,
    sidebarCollapsed: false,
    bootstrapped: true,
    activeProfile: 'real' as const,
    displayCurrency: 'CNY' as const,
    viewScope: 'investment' as const,
    groupScopeKey: '__all__',
    settings: {
      schemaVersion: 1,
      activeProfile: 'real' as const,
      baseCurrency: 'CNY' as const,
      displayCurrency: 'CNY' as const,
      colorConvention: 'cn_red_up' as const,
      theme: 'dark' as const,
      privacyBlurDefault: false,
      privacyBlurOnUnfocus: false,
      autoLockIdleMinutes: 15,
      lockOnSystemSleep: true,
      obligationReserveWindowDays: 30,
      quoteRefreshIntervalMinutes: 15,
      proxy: { mode: 'system' as const, protocol: 'http' as const, host: '127.0.0.1', port: 7890 }
    },
    security: {
      isLockEnabled: false,
      isLocked: false,
      lockConfigState: 'disabled' as const,
      privacyBlur: false,
      failedAttempts: 0,
      lockedUntilIso: null,
      sessionEpoch: 1
    },
    dbHealth: {
      state: 'healthy' as const,
      profile: 'real' as const,
      dbPath: 'data/gildstep.db',
      engineKind: 'node:sqlite' as const,
      writeGate: 'open' as const,
      errorCode: null,
      detectedSchemaVersion: 1,
      expectedSchemaVersion: 1,
      quarantineDir: null,
      message: null,
      ledgerGeneration: 1
    },
    accounts: [],
    assets: [],
    positions: [],
    groups: [
      {
        id: 'grp-default',
        name: '核心投资组合',
        scope: 'investment' as const,
        color: '#D6B872',
        isDefault: true,
        sortOrder: 0
      }
    ],
    localeState: {
      preference: 'zh-CN' as const,
      resolvedLocale: 'zh-CN' as const,
      systemLocale: 'zh-CN' as const
    },
    ...overrides
  }
  Object.assign(useAppStore.getInitialState(), nextState)
  useAppStore.setState(nextState, true)
}

describe('Tasks 17 & 18: Everyday 5-Tab UX, Pro Mode Folding, Onboarding, Sync UI & Privacy Canary', () => {
  beforeEach(() => {
    resetStoreForRender()
  })

  afterEach(() => {
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    useAppStore.setState(originalStoreInitial, true)
  })

  it('1. Sidebar renders strictly 5 everyday primary tabs with Pro Mode OFF and reveals Pro tools when toggled ON', () => {
    resetStoreForRender({ uiExperienceMode: 'simple', activeView: 'overview' })
    const simpleHtml = renderToStaticMarkup(React.createElement(Sidebar))

    // 5 Everyday Primary Nav Items
    expect(simpleHtml).toContain('data-testid="nav-overview"')
    expect(simpleHtml).toContain('data-testid="nav-holdings"')
    expect(simpleHtml).toContain('data-testid="nav-journal"')
    expect(simpleHtml).toContain('data-testid="nav-returns"')
    expect(simpleHtml).toContain('data-testid="nav-plan"')

    // Pro Mode items MUST be folded when uiExperienceMode === 'simple'
    expect(simpleHtml).not.toContain('data-testid="nav-rebalance"')
    expect(simpleHtml).not.toContain('data-testid="nav-intel"')
    expect(simpleHtml).not.toContain('data-testid="nav-alerts"')
    expect(simpleHtml).not.toContain('data-testid="nav-short_term"')

    // Round 7: Sidebar no longer duplicates the TitleBar brand logo/mark
    expect(simpleHtml).not.toContain('Gildstep')
    expect(simpleHtml).not.toContain('HF')

    // Toggle Pro Mode ON -> all advanced nav items appear
    resetStoreForRender({ uiExperienceMode: 'pro', activeView: 'overview' })
    const proHtml = renderToStaticMarkup(React.createElement(Sidebar))
    expect(proHtml).toContain('data-testid="nav-rebalance"')
    expect(proHtml).toContain('data-testid="nav-intel"')
    expect(proHtml).toContain('data-testid="nav-alerts"')
    expect(proHtml).toContain('data-testid="nav-short_term"')
  })

  it('2. TitleBar renders slim 5-item shell with K2 emblem while WorkspaceContextHeader renders honest storage & live quote badges', () => {
    const titleHtml = renderToStaticMarkup(React.createElement(TitleBar))
    expect(titleHtml).toContain('data-testid="titlebar-search-btn"')
    expect(titleHtml).toContain('data-testid="titlebar-privacy-btn"')
    expect(titleHtml).toContain('data-testid="titlebar-record-btn"')
    expect(titleHtml).not.toContain('演示账本')
    expect(titleHtml).not.toContain('HF')

    const headerHtml = renderToStaticMarkup(React.createElement(WorkspaceContextHeader))
    expect(headerHtml).toContain('data-testid="titlebar-sync-badge"')
    expect(headerHtml).toContain('data-testid="workspace-quote-status"')
    expect(headerHtml).not.toContain('仅本机离线')
  })

  it('3. OnboardingWizard renders 3-step zero-demo flow (Create/Restore, Valuation Timezone, Inline First Account) and enforces strict gating', () => {
    expect(
      shouldShowOnboardingWizard({
        bootstrapped: true,
        isLocked: false,
        dbHealthy: true,
        accountCount: 0,
        assetCount: 0,
        dismissed: false
      })
    ).toBe(true)

    // Existing ledger -> never show first-run onboarding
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

    // Unhealthy DB -> never show first-run onboarding (Recovery Screen takes over)
    expect(
      shouldShowOnboardingWizard({
        bootstrapped: true,
        isLocked: false,
        dbHealthy: false,
        accountCount: 0,
        assetCount: 0,
        dismissed: false
      })
    ).toBe(false)

    const step1Html = renderToStaticMarkup(
      React.createElement(OnboardingWizard, { forceOpen: true, initialStep: 1 })
    )
    expect(step1Html).toContain('data-testid="onboarding-wizard"')
    expect(step1Html).toContain('data-testid="onboarding-create-ledger-btn"')
    expect(step1Html).not.toContain('体验演示')

    const step2Html = renderToStaticMarkup(
      React.createElement(OnboardingWizard, { forceOpen: true, initialStep: 2 })
    )
    expect(step2Html).toContain('data-testid="onboarding-valuation-timezone"')
    expect(step2Html).toContain('Asia/Shanghai')

    const step3Html = renderToStaticMarkup(
      React.createElement(OnboardingWizard, { forceOpen: true, initialStep: 3 })
    )
    expect(step3Html).toContain('data-testid="onboarding-inline-account-form"')
    expect(step3Html).toContain('data-testid="tracking-mode-cards"')
  })

  it('4. TrackingModeCards & AccountModal map 1-to-1 to accounts.default_tracking_mode and explain XIRR hiding', () => {
    expect(recommendTrackingModeForAccountType('bank')).toBe('balance_only')
    expect(recommendTrackingModeForAccountType('fund_platform')).toBe('holdings_snapshot')
    expect(recommendTrackingModeForAccountType('broker')).toBe('transactions_full')

    const eligibilityIncomplete = evaluateXirrDisplayEligibility({
      trackingModes: ['holdings_snapshot']
    })
    expect(eligibilityIncomplete.showXirr).toBe(false)
    expect(eligibilityIncomplete.reasonCode).toBe('snapshot_tracking_mode')

    const eligibilityFull = evaluateXirrDisplayEligibility({
      trackingModes: ['transactions_full']
    })
    expect(eligibilityFull.showXirr).toBe(true)

    const cardsHtml = renderToStaticMarkup(
      React.createElement(TrackingModeCards, {
        selectedMode: 'holdings_snapshot',
        onSelectMode: () => {}
      })
    )
    expect(cardsHtml).toContain('data-testid="tracking-mode-card-balance_only"')
    expect(cardsHtml).toContain('data-testid="tracking-mode-card-holdings_snapshot"')
    expect(cardsHtml).toContain('data-testid="tracking-mode-card-transactions_full"')
    expect(cardsHtml).toContain('年化内部收益率')

    const modalHtml = renderToStaticMarkup(
      React.createElement(AccountModal, { open: true, onClose: () => {} })
    )
    expect(modalHtml).toContain('data-testid="tracking-mode-cards"')
  })

  it('5. OverlapCalibrationModal computes exact as_of_date delta preview (no double counting) and masks canary 8362517 under privacyBlur', () => {
    const overlap = detectOpeningSnapshotOverlap({
      openingSnapshot: {
        asOfDate: '2026-11-01',
        quantityScaled: 100_000_000_00, // 100 shares
        costBasisMinor: Number(PRIVACY_CANARY) // 83625.17
      },
      backfillTrade: {
        eventType: 'BUY',
        businessDate: '2026-10-15',
        quantityScaled: 40_000_000_00, // 40 shares
        grossAmountMinor: 300_000
      }
    })
    expect(overlap.hasOverlap).toBe(true)
    expect(overlap.naiveDoubleCountedQtyScaled).toBe(140_000_000_00)
    expect(overlap.calibratedOpeningQtyScaled).toBe(60_000_000_00)
    expect(overlap.finalCombinedQtyScaled).toBe(100_000_000_00)

    const afterOverlap = detectOpeningSnapshotOverlap({
      openingSnapshot: {
        asOfDate: '2026-11-01',
        quantityScaled: 100_000_000_00,
        costBasisMinor: Number(PRIVACY_CANARY)
      },
      backfillTrade: {
        eventType: 'BUY',
        businessDate: '2026-11-02',
        quantityScaled: 40_000_000_00,
        grossAmountMinor: 300_000
      }
    })
    expect(afterOverlap.hasOverlap).toBe(false)

    // Privacy Blur OFF -> visible
    const visibleHtml = renderToStaticMarkup(
      React.createElement(OverlapCalibrationModal, {
        open: true,
        symbol: 'AAPL',
        currency: 'CNY',
        overlap,
        onConfirmCalibrated: () => {},
        onCancel: () => {}
      })
    )
    expect(visibleHtml).toContain('data-testid="overlap-calibration-modal"')

    // Privacy Blur ON -> ZERO leak of canary 8362517 or 83,625.17!
    resetStoreForRender({
      security: {
        isLockEnabled: false,
        isLocked: false,
        lockConfigState: 'disabled',
        privacyBlur: true,
        failedAttempts: 0,
        lockedUntilIso: null,
        sessionEpoch: 1
      }
    })
    const blurredHtml = renderToStaticMarkup(
      React.createElement(OverlapCalibrationModal, {
        open: true,
        symbol: 'AAPL',
        currency: 'CNY',
        overlap,
        onConfirmCalibrated: () => {},
        onCancel: () => {}
      })
    )
    expect(blurredHtml).not.toContain(PRIVACY_CANARY)
    expect(blurredHtml).not.toContain(PRIVACY_CANARY_FORMATTED)
    expect(blurredHtml).toContain('••••••')
  })

  it('6. ReturnsView renders dual-scope toggle, Return Attribution Waterfall, XIRR hidden notice & masks canary 8362517', () => {
    resetStoreForRender({
      accounts: [
        {
          id: 'acc-1',
          name: '基金账户',
          institution: '蚂蚁财富',
          accountType: 'fund_platform',
          defaultCurrency: 'CNY',
          defaultTrackingMode: 'holdings_snapshot',
          isLiquidCash: false,
          includeInInvestment: true,
          groupId: 'grp-default',
          archived: false,
          notes: null
        }
      ],
      annualAttributionReport: {
        period: 2026,
        periodLabel: '2026',
        startDate: '2026-01-01',
        endDate: '2026-12-16',
        scope: 'investment',
        groupScopeKey: '__all__',
        baseCurrency: 'CNY',
        startNetWorthMinor: 1_000_000,
        endNetWorthMinor: 1_836_251,
        netExternalFlowMinor: 0,
        totalGainMinor: Number(PRIVACY_CANARY),
        marketPriceContributionMinor: Number(PRIVACY_CANARY),
        fxCurrencyContributionMinor: 0,
        fxBreakdown: [],
        dividendInterestMinor: 0,
        feesAndWithholdingTaxMinor: 0,
        reconciliationResidualMinor: 0,
        reconcilesExactly: true,
        topContributors: [],
        topDetractors: [],
        marketGroups: [],
        rebalanceSummary: {
          lookbackDays: 30,
          buckets: [],
          rebalanceActionsExecuted: 0
        },
        warnings: []
      } as never
    })

    const html = renderToStaticMarkup(
      React.createElement(ReturnsView, {
        viewScope: 'investment',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    // Round 7: Scope selection lives solely in WorkspaceContextHeader (no redundant second scope toggle in ReturnsView)
    expect(html).not.toContain('data-testid="returns-scope-toggle"')
    expect(html).toContain('data-testid="returns-attribution-waterfall"')
    expect(html).toContain('data-testid="returns-xirr-hidden-notice"')
    expect(html).toContain(PRIVACY_CANARY_FORMATTED)

    // Privacy Blur ON -> zero leak!
    resetStoreForRender({
      security: {
        isLockEnabled: false,
        isLocked: false,
        lockConfigState: 'disabled',
        privacyBlur: true,
        failedAttempts: 0,
        lockedUntilIso: null,
        sessionEpoch: 1
      },
      accounts: useAppStore.getState().accounts,
      annualAttributionReport: useAppStore.getState().annualAttributionReport
    })
    const blurredHtml = renderToStaticMarkup(
      React.createElement(ReturnsView, {
        viewScope: 'investment',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    expect(blurredHtml).not.toContain(PRIVACY_CANARY)
    expect(blurredHtml).not.toContain(PRIVACY_CANARY_FORMATTED)
  })

  it('7. PlanView exposes Goals/DCA/Obligations and Advanced Rebalance Lab even when Pro Mode is OFF', () => {
    resetStoreForRender({ uiExperienceMode: 'simple' })
    const html = renderToStaticMarkup(
      React.createElement(PlanView, {
        viewScope: 'investment',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    expect(html).toContain('data-testid="plan-view"')
    expect(html).toContain('data-testid="plan-open-rebalance-btn"')
  })

  it('8. HealthCenterModal renders all 11 everyday health checks cleanly', () => {
    expect(HEALTH_CENTER_11_CHECKLIST_META).toHaveLength(11)
    const html = renderToStaticMarkup(
      React.createElement(HealthCenterModal, { open: true, onClose: () => {} })
    )
    expect(html).toContain('data-testid="health-center-11-checklist"')
    for (const check of HEALTH_CENTER_11_CHECKLIST_META) {
      expect(html).toContain(`data-testid="health-check-pill-${check.id}"`)
    }
  })

  it('9. SyncCenterSection, GoogleDriveByoModal (5-step BYO), TailscalePairingModal (zero-secret QR + 6-digit SAS), and ConflictCenterModal (dual-vault adoption) render cleanly with zero jargon & zero canary leak', () => {
    const syncHtml = renderToStaticMarkup(React.createElement(SyncCenterSection))
    expect(syncHtml).toContain('data-testid="sync-card-tailscale"')
    expect(syncHtml).toContain('data-testid="sync-card-google-drive"')
    expect(syncHtml).toContain('data-testid="sync-more-options-toggle"')
    // LAN / WebDAV / Local Folder collapsed by default
    expect(syncHtml).not.toContain('data-testid="sync-more-options-body"')
    // Zero internal engineering jargon
    expect(syncHtml.toLowerCase()).not.toContain('manifest')
    expect(syncHtml.toLowerCase()).not.toContain('projection')

    expect(BYO_MIGRATION_STEPS).toHaveLength(5)
    const byoHtml = renderToStaticMarkup(
      React.createElement(GoogleDriveByoModal, { open: true, onClose: () => {} })
    )
    expect(byoHtml).toContain('data-testid="gdrive-byo-client-id-input"')
    expect(byoHtml).toContain('data-testid="gdrive-byo-client-secret-input"')
    for (const step of BYO_MIGRATION_STEPS) {
      expect(byoHtml).toContain(`data-testid="gdrive-byo-step-${step.id}"`)
    }

    // Without explicit sasCode prop, modal shows waiting state (never fake hardcoded '482 917') + real scannable QR SVG & pairing URI
    const waitingPairHtml = renderToStaticMarkup(
      React.createElement(TailscalePairingModal, { open: true, onClose: () => {} })
    )
    expect(waitingPairHtml).toContain('data-testid="tailscale-qr-svg"')
    expect(waitingPairHtml).toContain('data-testid="tailscale-copy-uri-btn"')
    expect(waitingPairHtml).toContain('data-pairing-uri="gildstep://pair/v1?p=')
    expect(waitingPairHtml).toContain('data-sas-state="waiting"')
    expect(waitingPairHtml).not.toContain('482 917')

    const pairHtml = renderToStaticMarkup(
      React.createElement(TailscalePairingModal, {
        open: true,
        onClose: () => {},
        sasCode: '519 204',
        trustedDevices: [
          {
            deviceId: 'dev-android-1',
            ledgerId: 'ledger-1',
            displayName: 'Pixel 9 Pro',
            platform: 'android',
            ed25519PublicKeyB64: 'ed-pub',
            x25519PublicKeyB64: 'x-pub',
            currentActorEpoch: 1,
            minKeyEpoch: 1,
            maxKeyEpoch: 1,
            status: 'active',
            pairedAt: '2026-12-16T00:00:00Z',
            lastSeenAt: null,
            revokedAt: null,
            revocationOpId: null,
            revocationSignatureB64: null
          }
        ]
      })
    )
    expect(pairHtml).toContain('data-testid="tailscale-qr-svg"')
    expect(pairHtml).toContain('data-testid="tailscale-copy-uri-btn"')
    expect(pairHtml).toContain('data-testid="tailscale-sas-code"')
    expect(pairHtml).toContain('data-sas-state="ready"')
    expect(pairHtml).toContain('519 204')
    expect(pairHtml).toContain('data-testid="trusted-device-row-dev-android-1"')
    expect(pairHtml).toContain('data-testid="revoke-device-btn-dev-android-1"')
    // Strictly ZERO secret material inside QR payload attribute or pairing URI
    expect(pairHtml.toLowerCase()).not.toContain('masterkey')
    expect(pairHtml.toLowerCase()).not.toContain('passphrase":')

    // ConflictCenterModal with privacy blur ON -> zero canary leak in conflict details or dual vault!
    resetStoreForRender({
      security: {
        isLockEnabled: false,
        isLocked: false,
        lockConfigState: 'disabled',
        privacyBlur: true,
        failedAttempts: 0,
        lockedUntilIso: null,
        sessionEpoch: 1
      }
    })
    const conflictHtml = renderToStaticMarkup(
      React.createElement(ConflictCenterModal, {
        open: true,
        onClose: () => {},
        conflicts: [
          {
            conflictId: 'cf-1',
            conflictKind: 'concurrent_economic_edit',
            bucketType: 'position',
            bucketKey: 'pos:acc1:AAPL',
            entityType: 'trade',
            entityId: 'ev-1',
            accountId: 'acc-1',
            instrumentId: 'AAPL',
            currency: 'USD',
            baselineOpId: null,
            conflictingOpIds: ['op-a', 'op-b'],
            details: { amount: PRIVACY_CANARY },
            localCommittedImpacted: true,
            status: 'open',
            resolutionOpId: null,
            resolvedDecision: null,
            detectedAt: '2026-12-16T03:00:00Z',
            resolvedAt: null
          },
          {
            conflictId: 'cf-broker', conflictKind: 'broker_order_mismatch', bucketType: 'position',
            bucketKey: 'position:account:symbol', entityType: 'ledger_event', entityId: 'ev-2',
            accountId: 'acc-1', instrumentId: 'AAPL', currency: 'USD', baselineOpId: null,
            conflictingOpIds: ['first', 'second'],
            details: { candidates: ['first', 'second'].map((operationId) => ({
              operationId, actorId: 'same-device', amount: PRIVACY_CANARY
            })) },
            localCommittedImpacted: true, status: 'open', resolutionOpId: null,
            resolvedDecision: null, detectedAt: '2026-12-16T03:00:00Z', resolvedAt: null
          }
        ],
        dualVaultComparison: {
          localVault: {
            ledgerId: 'ledger-local',
            accountCount: 8362517,
            transactionCount: 120,
            earliestBusinessDate: '2025-01-01',
            latestBusinessDate: '2026-12-16',
            baseCurrency: 'CNY'
          },
          remoteVault: {
            ledgerId: 'ledger-remote',
            accountCount: 4,
            transactionCount: 55,
            earliestBusinessDate: '2025-06-01',
            latestBusinessDate: '2026-12-15',
            baseCurrency: 'CNY'
          }
        }
      })
    )
    expect(conflictHtml).toContain('data-testid="dual-vault-adoption-panel"')
    expect(conflictHtml).toContain('conflict-keep-both-cf-1')
    expect(conflictHtml).not.toContain('conflict-keep-both-cf-broker')
    expect(conflictHtml.match(/type="radio" name="cf-broker"/g)).toHaveLength(2)
    expect(conflictHtml).toContain('data-testid="conflict-keep-local-cf-1"')
    expect(conflictHtml).toContain('data-testid="conflict-keep-remote-cf-1"')
    expect(conflictHtml).not.toContain(PRIVACY_CANARY)
  })

  it('10. SettingsView exposes Pro Mode master toggle, folds MCP/Broker APIs when OFF, reveals them when ON, and removes all Demo switchers', () => {
    resetStoreForRender({ uiExperienceMode: 'simple' })
    const simpleHtml = renderToStaticMarkup(
      React.createElement(SettingsView, {
        viewScope: 'investment',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    expect(simpleHtml).toContain('data-testid="pro-mode-master-toggle"')
    expect(simpleHtml).toContain('data-testid="settings-valuation-timezone-select"')
    expect(simpleHtml).toContain('data-testid="sync-center-section"')
    expect(simpleHtml).toContain('data-testid="broker-sync-pro-folded-card"')
    expect(simpleHtml).toContain('data-testid="developer-mcp-folded-card"')
    // Zero Demo switchers in production SettingsView
    expect(simpleHtml).not.toContain('data-testid="profile-switch-btn"')

    resetStoreForRender({ uiExperienceMode: 'pro' })
    const proHtml = renderToStaticMarkup(
      React.createElement(SettingsView, {
        viewScope: 'investment',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    expect(proHtml).toContain('data-testid="developer-mcp-pro-panel"')
    expect(proHtml).not.toContain('data-testid="broker-sync-pro-folded-card"')
    expect(proHtml).not.toContain('data-testid="developer-mcp-folded-card"')
  })
})
