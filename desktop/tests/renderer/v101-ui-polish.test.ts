import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AccountRecord,
  AppUpdateStateSnapshot,
  AutoExecutionStateSnapshot,
  CashAccountBalance,
  ComputedPosition,
  InstrumentDossierData,
  LocalAgentConfigRecord,
  OcrWatchlistCandidate,
  PreTradeImpactResult,
  SymbolFollowUpResult,
  WatchlistItemRecord
} from '../../src/shared/types/domain'
import type { FolioApi } from '../../src/shared/types/ipc'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import {
  createAppStore,
  INITIAL_SECURITY_STATUS,
  useAppStore
} from '../../src/renderer/stores/useAppStore'
import App, { AppUpdateBanner } from '../../src/renderer/App'
import { SettingsView } from '../../src/renderer/views/SettingsView'
import { AgentDecisionWorkbench } from '../../src/renderer/components/v7/AgentDecisionWorkbench'
import {
  formatDailyLossPctMagnitude,
  parseDailyLossPctToNegativeBps,
  ShortTermTradingView
} from '../../src/renderer/views/ShortTermTradingView'
import {
  computePreTradeInputFingerprint,
  PreTradeSimulatorPanel
} from '../../src/renderer/components/dossier/PreTradeSimulatorPanel'
import { HoldingsView } from '../../src/renderer/views/HoldingsView'
import {
  AssetReviewDrawer,
  copyFollowUpPromptToClipboard
} from '../../src/renderer/components/modals/AssetReviewDrawer'

const originalStoreInitial = { ...useAppStore.getInitialState() }

function applyStoreState(patch: Partial<ReturnType<typeof useAppStore.getInitialState>>): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

function makeUpdateState(
  overrides: Partial<AppUpdateStateSnapshot['download']> = {},
  settingsOverrides: Partial<AppUpdateStateSnapshot['settings']> = {}
): AppUpdateStateSnapshot {
  return {
    settings: {
      autoCheckOnStartup: true,
      autoDownloadUpdates: false,
      ...settingsOverrides
    },
    download: {
      status: 'available',
      targetVersion: '1.0.2',
      assetName: 'Gildstep-Setup-1.0.2.exe',
      isPortableRuntime: false,
      downloadedBytes: 0,
      totalBytes: 100_000_000,
      progressPct: 0,
      sha256Verified: false,
      downloadedPath: null,
      backupPathBeforeUpgrade: null,
      errorMessage: null,
      updatedAt: '2026-12-14T04:00:00.000Z',
      ...overrides
    },
    lastCheck: {
      currentVersion: '1.0.1',
      latestVersion: '1.0.2',
      updateAvailable: true,
      releaseName: 'v1.0.2',
      releaseUrl: 'https://github.com/suirinx/gildstep/releases/tag/v1.0.2',
      publishedAt: '2026-12-14T03:00:00.000Z',
      releaseNotesSummary: 'Auto-updater and risk guardrail hardening',
      checkedAt: '2026-12-14T04:00:00.000Z',
      status: 'update_available',
      errorMessage: null,
      installerAssetName: 'Gildstep-Setup-1.0.2.exe',
      installerAssetUrl:
        'https://github.com/suirinx/gildstep/releases/download/v1.0.2/Gildstep-Setup-1.0.2.exe',
      portableAssetName: 'Gildstep-1.0.2-portable.exe',
      portableAssetUrl:
        'https://github.com/suirinx/gildstep/releases/download/v1.0.2/Gildstep-1.0.2-portable.exe',
      sha256SumsUrl:
        'https://github.com/suirinx/gildstep/releases/download/v1.0.2/SHA256SUMS.txt'
    }
  }
}

function makeShortTermState(options?: {
  maxDailyLossBps?: number
  liveBridgeEnabled?: boolean
  liveDispatchDisabledReason?: string | null
  useDedicatedPendingOrders?: boolean
}): AutoExecutionStateSnapshot {
  const pendingOrder = {
    id: 'ord-pending-v101',
    ruleId: 'rule-tpsl-1',
    idempotencyKey: 'idem-pending-v101',
    symbol: '300750',
    market: 'CN_A' as const,
    name: 'Beta Battery',
    side: 'sell' as const,
    executionMode: 'live_bridge' as const,
    adapter: 'miniqmt_loopback' as const,
    requestedQtyShares: 8362517,
    filledQtyShares: 0,
    limitPriceScaled: toScaledPrice(8362517),
    fillPriceScaled: null,
    grossAmountMinor: toMinorUnits(8362517, 'CNY'),
    feeAndTaxMinor: 0,
    status: 'pending_confirm' as const,
    riskDecisionReason: 'Awaiting manual confirmation 8362517',
    bridgeResponseSummary: null,
    createdAt: '2026-12-14T04:00:00.000Z',
    updatedAt: '2026-12-14T04:00:00.000Z'
  }

  return {
    config: {
      liveBridgeEnabled: options?.liveBridgeEnabled ?? false,
      adapter: 'paper_sim',
      loopbackEndpointUrl: 'http://127.0.0.1:18888/order',
      requireHumanConfirmForLive: true,
      emergencyKillSwitch: false,
      maxSingleOrderMinor: toMinorUnits(50_000, 'CNY'),
      maxDailyOrderCount: 20,
      maxDailyLossBps: options?.maxDailyLossBps ?? -300,
      enforceCnTPlus1: true,
      paperCommissionBps: 3,
      paperStampDutySellBps: 5,
      paperSlippageBps: 5,
      updatedAt: '2026-12-14T04:00:00.000Z'
    },
    riskStatus: {
      killSwitchActive: false,
      liveBridgeEnabled: options?.liveBridgeEnabled ?? false,
      dailyOrderCount: 1,
      maxDailyOrderCount: 20,
      dailyLossBps: -80,
      dailyLossBreakerTripped: false,
      pendingConfirmCount: 1,
      liveDispatchDisabledReason: options?.liveDispatchDisabledReason ?? null
    },
    paperAccount: {
      id: 'paper-default',
      currency: 'CNY',
      initialCashMinor: toMinorUnits(1_000_000, 'CNY'),
      cashMinor: toMinorUnits(900_000, 'CNY'),
      frozenCashMinor: 0,
      holdingsMarketValueMinor: toMinorUnits(100_000, 'CNY'),
      totalEquityMinor: toMinorUnits(1_000_000, 'CNY'),
      realizedPnlMinor: 0,
      unrealizedPnlMinor: 0,
      totalReturnBps: 0,
      dailyStartEquityMinor: toMinorUnits(1_000_000, 'CNY'),
      dailyPnlBps: 0,
      updatedAt: '2026-12-14T04:00:00.000Z'
    },
    paperPositions: [],
    rules: [
      {
        id: 'rule-tpsl-1',
        symbol: '300750',
        market: 'CN_A',
        name: 'Beta Battery',
        side: 'sell',
        ruleKind: 'stop_profit_loss',
        triggerPriceScaled: toScaledPrice(160),
        stopLossPriceScaled: toScaledPrice(8362517),
        triggerPctBps: null,
        limitPriceScaled: toScaledPrice(158),
        quantityShares: 200,
        maxAmountMinor: toMinorUnits(32_000, 'CNY'),
        executionMode: 'paper',
        requireHumanConfirm: true,
        status: 'active',
        note: 'TP/SL bracket',
        lastEvaluatedAt: null,
        triggeredAt: null,
        createdAt: '2026-12-14T04:00:00.000Z',
        updatedAt: '2026-12-14T04:00:00.000Z'
      }
    ],
    orders: options?.useDedicatedPendingOrders ? [] : [pendingOrder],
    pendingConfirmOrders: options?.useDedicatedPendingOrders ? [pendingOrder] : undefined,
    auditLogs: [],
    isolationNotice: 'Isolated paper execution database'
  }
}

function makePreTradeImpact(
  overrides: Partial<PreTradeImpactResult> = {},
  cashOverrides: Partial<PreTradeImpactResult['cashImpact']> = {}
): PreTradeImpactResult {
  return {
    symbol: 'AAPL',
    market: 'US',
    assetName: 'Apple Inc.',
    currency: 'USD',
    baseCurrency: 'CNY',
    action: 'buy',
    plannedAmountMinor: toMinorUnits(10_000, 'USD'),
    plannedAmountBaseMinor: toMinorUnits(72_000, 'CNY'),
    estimatedUnitPriceScaled: toScaledPrice(185.5),
    estimatedQuantityScaled: toScaledQty(53.9),
    estimatedFeeBaseMinor: toMinorUnits(72, 'CNY'),
    cashImpact: {
      availableCashBeforeBaseMinor: toMinorUnits(200_000, 'CNY'),
      availableCashAfterBaseMinor: toMinorUnits(128_000, 'CNY'),
      realInvestableBeforeBaseMinor: toMinorUnits(150_000, 'CNY'),
      realInvestableAfterBaseMinor: toMinorUnits(78_000, 'CNY'),
      reserve30dBaseMinor: toMinorUnits(50_000, 'CNY'),
      breachesReserveRedline: false,
      shortfallDeltaBaseMinor: 0,
      reserveWindowDays: 45,
      fxComplete: true,
      sellCappedToHolding: false,
      ...cashOverrides
    },
    concentrationImpact: {
      symbolWeightBeforeBps: 1000,
      symbolWeightAfterBps: 1500,
      assetClass: 'equity_us',
      assetClassWeightBeforeBps: 2500,
      assetClassWeightAfterBps: 3000,
      marketWeightBeforeBps: 2500,
      marketWeightAfterBps: 3000,
      currencyWeightBeforeBps: 2500,
      currencyWeightAfterBps: 3000,
      maxDriftBeforeBps: 200,
      maxDriftAfterBps: 400
    },
    riskFlagChanges: [],
    overlapHits: [],
    stressDeltas: [],
    technicalGuardrail: {
      available: true,
      biasMa5Pct: 1.2,
      overextendedAboveMa5: false,
      buyZoneSignal: 'neutral',
      maAlignment: 'bullish_aligned',
      recommendedTranches: []
    },
    overallVerdict: 'clear',
    warnings: [],
    computedAt: '2026-12-14T04:00:00.000Z',
    ...overrides
  }
}

function makeHoldingsCanaryFixtures(): {
  accounts: AccountRecord[]
  cashBalances: CashAccountBalance[]
  positions: ComputedPosition[]
  watchlistItems: WatchlistItemRecord[]
  ocrCandidates: OcrWatchlistCandidate[]
} {
  const accounts: AccountRecord[] = [
    {
      id: 'acc-secret-1',
      name: 'CMB Private 8362517',
      institution: 'CMB',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-1',
      notes: null,
      archived: false
    }
  ]

  const cashBalances: CashAccountBalance[] = [
    {
      accountId: 'acc-secret-1',
      currency: 'CNY',
      groupId: 'grp-1',
      includeInInvestment: true,
      isLiquidCash: true,
      totalMinor: toMinorUnits(8362517, 'CNY'),
      frozenMinor: 0,
      availableMinor: toMinorUnits(8362517, 'CNY'),
      latestCheckpointDate: null,
      reconciliationDiscrepancyMinor: 0
    }
  ]

  const positions: ComputedPosition[] = [
    {
      assetId: 'ast-600519',
      accountId: 'acc-secret-1',
      effectiveGroupId: 'grp-1',
      includeInInvestment: true,
      asset: {
        id: 'ast-600519',
        symbol: '600519',
        market: 'CN_A',
        assetClass: 'equity_cn',
        name: 'Kweichow Moutai',
        currency: 'CNY',
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        lotSizeScaled: toScaledQty(100),
        allowFractional: false,
        minTradeMinor: 0,
        defaultFeeBps: 3,
        includeInInvestment: true,
        accountId: 'acc-secret-1',
        groupId: 'grp-1',
        metadataJson: null,
        archived: false
      },
      quantityScaled: toScaledQty(100),
      pendingBuyAmountMinor: 0,
      avgCostUnitPriceScaled: toScaledPrice(1400),
      costBasisMinor: toMinorUnits(140_000, 'CNY'),
      costBasisBaseMinor: toMinorUnits(140_000, 'CNY'),
      marketPriceScaled: toScaledPrice(1500),
      priceSource: 'eastmoney_push2',
      priceUnit: 'share',
      quoteAt: '2026-12-14T04:00:00.000Z',
      navDate: null,
      isManualOverride: false,
      marketValueMinor: toMinorUnits(150_000, 'CNY'),
      marketValueBaseMinor: toMinorUnits(150_000, 'CNY'),
      fxRateToBaseMicros: 1_000_000,
      missingPrice: false,
      missingFx: false,
      pricePnlBaseMinor: toMinorUnits(10_000, 'CNY'),
      fxPnlBaseMinor: 0,
      dividendBaseMinor: 0,
      uncapitalizedFeeBaseMinor: 0,
      realizedPnlBaseMinor: 0,
      unrealizedPnlBaseMinor: toMinorUnits(10_000, 'CNY'),
      totalNetPnlBaseMinor: toMinorUnits(10_000, 'CNY'),
      returnRatio: 0.0714
    }
  ]

  const watchlistItems: WatchlistItemRecord[] = [
    {
      id: 'wl-secret-1',
      instrumentId: null,
      symbol: 'AAPL',
      market: 'US',
      name: 'Secret Watchlist 8362517',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us',
      targetBuyPriceScaled: toScaledPrice(180),
      drawdownFromHighBps: null,
      high52wPriceScaled: null,
      thesisNote: null,
      strategyTag: null,
      latestPriceScaled: toScaledPrice(185),
      latestQuoteAt: null,
      alertRuleId: null,
      triggerStatus: 'watching',
      createdAt: '2026-12-14T04:00:00.000Z',
      updatedAt: '2026-12-14T04:00:00.000Z'
    }
  ]

  const ocrCandidates: OcrWatchlistCandidate[] = [
    {
      symbol: '600519',
      market: 'CN_A',
      name: 'OCR Candidate 8362517',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'equity_cn',
      targetBuyPriceScaled: toScaledPrice(1400),
      confidence: 'high',
      sourceLine: '600519 OCR Candidate 8362517 1400'
    }
  ]

  return { accounts, cashBalances, positions, watchlistItems, ocrCandidates }
}

describe('v1.0.1 UI Polish — Auto-Updater, 3-CLI Bind, Risk Form, Pre-Trade Fingerprint, OCR & Privacy Blur', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
    useAppStore.setState({
      ...originalStoreInitial,
      security: INITIAL_SECURITY_STATUS
    })
  })

  it('App Update Banner renders available, downloading progress, verified NSIS install, portable guide, and honors dismiss', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      bootstrapped: true,
      appUpdateState: makeUpdateState({ status: 'available' }),
      githubUpdateCheck: makeUpdateState().lastCheck,
      downloadingUpdate: false,
      installingUpdate: false,
      updateBannerDismissedVersion: null
    })
    setRendererLocale('en')

    const appHtml = renderToStaticMarkup(React.createElement(App))
    expect(appHtml).toContain('data-testid="app-update-banner"')
    expect(appHtml).toContain('Gildstep v1.0.2 is available')
    expect(appHtml).toContain('data-testid="app-update-download-btn"')
    expect(appHtml).toContain('data-testid="app-update-release-btn"')
    expect(appHtml).toContain('data-testid="app-update-dismiss-btn"')
    expect(appHtml).not.toContain('target="_blank"')

    // Downloading progress state
    applyStoreState({
      appUpdateState: makeUpdateState({ status: 'downloading', progressPct: 64 }),
      downloadingUpdate: true
    })
    const downloadingHtml = renderToStaticMarkup(React.createElement(AppUpdateBanner))
    expect(downloadingHtml).toContain('data-update-status="downloading"')
    expect(downloadingHtml).toContain('data-testid="app-update-progress-bar"')
    expect(downloadingHtml).toContain('Downloading update (64%)')
    expect(downloadingHtml).not.toContain('data-testid="app-update-download-btn"')

    // Verified ready (NSIS)
    applyStoreState({
      appUpdateState: makeUpdateState({
        status: 'ready_to_install',
        sha256Verified: true,
        isPortableRuntime: false,
        progressPct: 100
      }),
      downloadingUpdate: false
    })
    const readyNsisHtml = renderToStaticMarkup(React.createElement(AppUpdateBanner))
    expect(readyNsisHtml).toContain('data-testid="app-update-verified-badge"')
    expect(readyNsisHtml).toContain('SHA-256 verified')
    expect(readyNsisHtml).toContain('data-testid="app-update-install-btn"')
    expect(readyNsisHtml).toContain('Install &amp; Restart')

    // Verified ready (Portable)
    applyStoreState({
      appUpdateState: makeUpdateState({
        status: 'ready_to_install',
        sha256Verified: true,
        isPortableRuntime: true,
        progressPct: 100
      })
    })
    const readyPortableHtml = renderToStaticMarkup(React.createElement(AppUpdateBanner))
    expect(readyPortableHtml).toContain('data-testid="app-update-portable-btn"')
    expect(readyPortableHtml).toContain('Open Portable Package')
    expect(readyPortableHtml).not.toContain('data-testid="app-update-install-btn"')

    // Dismissed version hides banner
    applyStoreState({ updateBannerDismissedVersion: '1.0.2' })
    expect(renderToStaticMarkup(React.createElement(AppUpdateBanner))).toBe('')
  })

  it('SettingsView renders App Updater toggles, SHA-256 verified badge, Silent/Wizard/Portable install CTAs, and masks backup path canary 8362517 under Privacy Blur', async () => {
    const props = {
      viewScope: 'net_worth' as const,
      groupScopeKey: 'ALL',
      displayCurrency: 'CNY' as const
    }
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      appVersion: '1.0.1',
      appUpdateState: makeUpdateState({
        status: 'ready_to_install',
        sha256Verified: true,
        isPortableRuntime: false,
        backupPathBeforeUpgrade: 'D:\\backups\\gildstep-pre-upgrade-8362517.db'
      }),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const nsisHtml = renderToStaticMarkup(React.createElement(SettingsView, props))
    expect(nsisHtml).toContain('data-testid="settings-app-updater-section"')
    expect(nsisHtml).toContain('data-testid="updater-auto-check-checkbox"')
    expect(nsisHtml).toContain('data-testid="updater-auto-download-checkbox"')
    expect(nsisHtml).toContain('data-testid="updater-sha256-verified-badge"')
    expect(nsisHtml).toContain('SHA-256 Verified')
    expect(nsisHtml).toContain('data-testid="updater-install-silent-btn"')
    expect(nsisHtml).toContain('data-testid="updater-install-wizard-btn"')
    expect(nsisHtml).toContain('data-testid="updater-backup-notice"')
    expect(nsisHtml).toContain('8362517')

    // Portable runtime switches to Portable Guide CTA
    applyStoreState({
      appUpdateState: makeUpdateState({
        status: 'ready_to_install',
        sha256Verified: true,
        isPortableRuntime: true,
        backupPathBeforeUpgrade: 'D:\\backups\\gildstep-pre-upgrade-8362517.db'
      }),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const portableMaskedHtml = renderToStaticMarkup(React.createElement(SettingsView, props))
    expect(portableMaskedHtml).toContain('data-testid="updater-portable-guide-btn"')
    expect(portableMaskedHtml).not.toContain('data-testid="updater-install-silent-btn"')
    expect(portableMaskedHtml).not.toContain('8362517')

    // Store actions wire updater IPC cleanly
    const snapshot = makeUpdateState({ status: 'ready_to_install', sha256Verified: true })
    const api = {
      getAppUpdateState: vi.fn(async () => ({ ok: true as const, data: snapshot })),
      setAppUpdateSettings: vi.fn(async () => ({ ok: true as const, data: snapshot })),
      downloadAppUpdate: vi.fn(async () => ({ ok: true as const, data: snapshot })),
      installAppUpdate: vi.fn(async () => ({
        ok: true as const,
        data: {
          launched: true,
          isPortable: false,
          backupPath: 'D:\\backups\\pre.db',
          targetPath: 'D:\\updates\\Setup.exe',
          message: 'Installer launched'
        }
      }))
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    await store.getState().loadAppUpdateState()
    await store.getState().setAppUpdateSettings({ autoDownloadUpdates: true })
    await store.getState().downloadAppUpdate({ targetVersion: '1.0.2' })
    const installRes = await store.getState().installAppUpdate({ silent: true })
    expect(installRes?.ok && installRes.data.launched).toBe(true)
    store.getState().dismissUpdateBanner('1.0.2')
    expect(store.getState().updateBannerDismissedVersion).toBe('1.0.2')
  })

  it('AgentDecisionWorkbench renders 3-CLI bind bar, native Claude provider & preset, and masks personal symbol suggestions under Privacy Blur', async () => {
    const { positions, watchlistItems } = makeHoldingsCanaryFixtures()
    const canaryPositions: ComputedPosition[] = positions.map((p) => ({
      ...p,
      asset: { ...p.asset, name: 'Private Holding 8362517' }
    }))
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      positions: canaryPositions,
      watchlistItems,
      agentConfig: {
        preferredProvider: 'custom_cli',
        defaultStrategyLens: 'rebalance_value',
        includeAmounts: false,
        privacyMode: 'privacy_ratio_only',
        marketCloseReminderEnabled: false,
        customCliConfigured: true,
        customCliLabel: 'claude',
        customCliArgsPreset: 'claude_code_json',
        timeoutSeconds: 120,
        maxIntelHeadlines: 20,
        updatedAt: '2026-12-14T04:00:00.000Z'
      },
      agentConfigLoaded: true,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        configLoadedOverride: true,
        initialTargetMode: 'single_symbol',
        initialEngineConfigOpen: true
      })
    )
    expect(unmaskedHtml).toContain('data-testid="agent-bind-cli-bar"')
    expect(unmaskedHtml).toContain('data-testid="bind-claude-cli-btn"')
    expect(unmaskedHtml).toContain('data-testid="bind-codex-cli-btn"')
    expect(unmaskedHtml).toContain('data-testid="bind-agy-cli-btn"')
    expect(unmaskedHtml).toContain('data-agent-provider="claude"')
    expect(unmaskedHtml).toContain('Claude Code CLI')
    expect(unmaskedHtml).toContain('Private Holding 8362517')
    expect(unmaskedHtml).toContain('Secret Watchlist 8362517')

    // Privacy Blur ON: personal holding/watchlist display names must NOT leak in autocomplete datalist
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        configLoadedOverride: true,
        initialTargetMode: 'single_symbol',
        initialEngineConfigOpen: true
      })
    )
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('Private Holding')
    expect(maskedHtml).not.toContain('Secret Watchlist')
    expect(maskedHtml).not.toContain('agent-symbol-suggestions')

    // Store bindProviderCli wires provider + verifyProtocol cleanly
    const boundConfig: LocalAgentConfigRecord = {
      preferredProvider: 'claude',
      defaultStrategyLens: 'rebalance_value',
      includeAmounts: false,
      privacyMode: 'privacy_ratio_only',
      marketCloseReminderEnabled: false,
      customCliConfigured: true,
      customCliLabel: 'claude 1.2',
      customCliArgsPreset: 'claude_code_json',
      timeoutSeconds: 120,
      maxIntelHeadlines: 20,
      updatedAt: '2026-12-14T04:00:00.000Z'
    }
    const api = {
      bindProviderCli: vi.fn(async () => ({
        ok: true as const,
        data: {
          provider: 'claude' as const,
          detected: true,
          bound: true,
          protocolVerified: true,
          label: 'claude 1.2',
          versionText: '1.2.0',
          warning: null,
          config: boundConfig
        }
      })),
      detectAgentProviders: vi.fn(async () => ({ ok: true as const, data: [] }))
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    const res = await store.getState().bindProviderCli('claude', true)
    expect(res?.ok && res.data.protocolVerified).toBe(true)
    expect(api.bindProviderCli).toHaveBeenCalledWith({ provider: 'claude', verifyProtocol: true })
    expect(store.getState().agentConfig?.preferredProvider).toBe('claude')
  })

  it('ShortTermTradingView formats -300 bps as positive 3.0%, converts back to negative bps, caps maxDailyOrders at 200, and exposes Stop-Loss input for stop_profit_loss rules', () => {
    expect(formatDailyLossPctMagnitude(-300)).toBe('3.0')
    expect(formatDailyLossPctMagnitude(300)).toBe('3.0')
    expect(parseDailyLossPctToNegativeBps('3.0')).toBe(-300)
    expect(parseDailyLossPctToNegativeBps('12.5')).toBe(-1250)

    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      activeProfile: 'real',
      autoExecutionState: makeShortTermState({ maxDailyLossBps: -300 }),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const html = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, {
        initialSubTab: 'auto_orders',
        initialRuleKind: 'stop_profit_loss'
      })
    )
    expect(html).toMatch(/data-testid="config-max-daily-loss-input"[^>]*value="3\.0"/)
    expect(html).toMatch(/data-testid="config-max-daily-orders-input"[^>]*max="200"/)
    expect(html).toContain('data-testid="saved-live-bridge-badge"')
    expect(html).toContain('Live Bridge OFF (Paper-Only)')
    expect(html).toContain('data-testid="rule-stop-loss-field"')
    expect(html).toContain('Take-Profit Price')
    expect(html).toContain('Stop-Loss Price')
    expect(html).toContain('8,362,517')
  })

  it('ShortTermTradingView renders Scheme A Live Preview banner, disables live toggle in demo profile, reads pendingConfirmOrders, and disables Approve/Reject under Privacy Blur', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      activeProfile: 'real',
      autoExecutionState: makeShortTermState({
        liveDispatchDisabledReason: 'SCHEME_A_LIVE_PREVIEW_ONLY',
        useDedicatedPendingOrders: true
      }),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const previewHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'auto_orders' })
    )
    expect(previewHtml).toContain('data-testid="live-preview-only-banner"')
    expect(previewHtml).toContain('Live Preview Only (No Real Dispatch)')
    expect(previewHtml).toContain('data-pending-order-id="ord-pending-v101"')
    expect(previewHtml).not.toMatch(/data-testid="approve-order-btn-ord-pending-v101"[^>]*disabled=""/)

    // Privacy Blur ON: Approve & Reject buttons MUST be disabled, privacy notice shown, zero 8362517 leak
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'auto_orders' })
    )
    expect(maskedHtml).toContain('data-testid="pending-confirm-privacy-notice"')
    expect(maskedHtml).toContain('press P to unmask order details')
    expect(maskedHtml).toMatch(/disabled=""[^>]*data-testid="approve-order-btn-ord-pending-v101"/)
    expect(maskedHtml).toMatch(/disabled=""[^>]*data-testid="reject-order-btn-ord-pending-v101"/)
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('8,362,517')

    // Demo profile disables live bridge checkbox & live_bridge option
    applyStoreState({
      activeProfile: 'demo',
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    const demoHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'auto_orders' })
    )
    expect(demoHtml).toContain('data-testid="live-preview-only-banner"')
    expect(demoHtml).toContain('Demo profile cannot enable live bridge')
    expect(demoHtml).toMatch(/data-testid="config-live-bridge-checkbox"[^>]*disabled=""/)
    expect(demoHtml).toMatch(/value="live_bridge"[^>]*disabled=""/)
  })

  it('PreTradeSimulatorPanel invalidates stale results via inputFingerprint and renders dynamic reserveWindowDays plus missing-FX & oversell caution banners', () => {
    const baseFpInput = {
      symbol: 'AAPL',
      market: 'US' as const,
      action: 'buy' as const,
      amountMinor: toMinorUnits(10_000, 'USD'),
      quantityScaled: null,
      unitPriceScaled: toScaledPrice(185.5),
      currency: 'USD' as const,
      tranches: 3,
      scope: 'investment' as const,
      groupScopeKey: 'ALL'
    }
    const baseFp = computePreTradeInputFingerprint(baseFpInput)
    expect(computePreTradeInputFingerprint({ ...baseFpInput, action: 'sell' })).not.toBe(baseFp)
    expect(
      computePreTradeInputFingerprint({ ...baseFpInput, amountMinor: toMinorUnits(25_000, 'USD') })
    ).not.toBe(baseFp)
    expect(computePreTradeInputFingerprint({ ...baseFpInput, tranches: 5 })).not.toBe(baseFp)
    expect(computePreTradeInputFingerprint({ ...baseFpInput, scope: 'net_worth' })).not.toBe(baseFp)
    expect(computePreTradeInputFingerprint({ ...baseFpInput, groupScopeKey: 'grp-2' })).not.toBe(baseFp)

    // Matching fingerprint renders dynamic 45D window + caution banners
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      viewScope: 'investment',
      groupScopeKey: 'ALL',
      preTradeImpact: makePreTradeImpact(
        { overallVerdict: 'caution' },
        { reserveWindowDays: 45, fxComplete: false, sellCappedToHolding: true }
      ),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const validHtml = renderToStaticMarkup(
      React.createElement(PreTradeSimulatorPanel, {
        symbol: 'AAPL',
        market: 'US',
        assetId: 'asset-aapl',
        currency: 'USD',
        defaultPriceScaled: toScaledPrice(185.5),
        initialAction: 'buy',
        initialAmountDraft: '10000'
      })
    )
    expect(validHtml).toContain('data-testid="pretrade-verdict-banner"')
    expect(validHtml).toContain('Cash &amp; 45D Obligation Reserve')
    expect(validHtml).toContain('data-testid="pretrade-missing-fx-banner"')
    expect(validHtml).toContain('data-testid="pretrade-sell-capped-banner"')
    expect(validHtml).toContain('data-testid="pretrade-carry-trade-btn"')

    // Switching direction (buy -> sell) immediately invalidates stale result & removes Carry CTA
    const staleDirectionHtml = renderToStaticMarkup(
      React.createElement(PreTradeSimulatorPanel, {
        symbol: 'AAPL',
        market: 'US',
        assetId: 'asset-aapl',
        currency: 'USD',
        initialAction: 'sell',
        initialAmountDraft: '10000'
      })
    )
    expect(staleDirectionHtml).toContain('data-testid="pretrade-empty-state"')
    expect(staleDirectionHtml).not.toContain('data-testid="pretrade-verdict-banner"')
    expect(staleDirectionHtml).not.toContain('data-testid="pretrade-carry-trade-btn"')

    // Changing planned amount immediately invalidates stale result
    const staleAmountHtml = renderToStaticMarkup(
      React.createElement(PreTradeSimulatorPanel, {
        symbol: 'AAPL',
        market: 'US',
        assetId: 'asset-aapl',
        currency: 'USD',
        initialAction: 'buy',
        initialAmountDraft: '25000'
      })
    )
    expect(staleAmountHtml).toContain('data-testid="pretrade-empty-state"')
    expect(staleAmountHtml).not.toContain('data-testid="pretrade-verdict-banner"')
  })

  it('HoldingsView enforces OCR stale preview guard and masks accounts, cash cards, row titles, and OCR names under Privacy Blur', () => {
    const { accounts, cashBalances, positions, ocrCandidates } = makeHoldingsCanaryFixtures()
    const baseProps = {
      viewScope: 'net_worth' as const,
      groupScopeKey: 'ALL',
      displayCurrency: 'CNY' as const
    }

    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      accounts,
      cashBalances,
      positions,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    // OCR stale preview: edited text differs from last preview -> notice shown & commit disabled
    const staleOcrHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        ...baseProps,
        initialTab: 'watchlist',
        initialOcrPanelOpen: true,
        initialOcrRawText: '600519 1400\nAAPL 185',
        initialOcrPreviewText: '600519 1400',
        initialOcrCandidates: ocrCandidates
      })
    )
    expect(staleOcrHtml).toContain('data-testid="watchlist-ocr-stale-notice"')
    expect(staleOcrHtml).toContain('Text changed since the last extraction')
    expect(staleOcrHtml).toMatch(/data-testid="watchlist-ocr-commit-btn"[^>]*disabled=""/)

    // Unmasked positions tab displays account names and title tooltips
    const unmaskedPosHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, { ...baseProps, initialTab: 'positions' })
    )
    expect(unmaskedPosHtml).toContain('CMB Private 8362517')
    expect(unmaskedPosHtml).toContain('title="CMB Private 8362517"')

    // Privacy Blur ON: ZERO account name or 8362517 canary in options, cash cards, row titles, or OCR candidate names
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedPosHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, { ...baseProps, initialTab: 'positions' })
    )
    expect(maskedPosHtml).toContain('•••••• #1')
    expect(maskedPosHtml).not.toContain('CMB Private')
    expect(maskedPosHtml).not.toContain('title="CMB Private 8362517"')
    expect(maskedPosHtml).not.toContain('8362517')

    const maskedOcrHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        ...baseProps,
        initialTab: 'watchlist',
        initialOcrPanelOpen: true,
        initialOcrRawText: '600519 OCR Candidate 8362517',
        initialOcrCandidates: ocrCandidates
      })
    )
    expect(maskedOcrHtml).toContain('••••••')
    expect(maskedOcrHtml).not.toContain('OCR Candidate 8362517')
    expect(maskedOcrHtml).not.toContain('8362517')
  })

  it('AssetReviewDrawer guards followUpCopied badge/clipboard helper so manual_paste or rejected clipboard never fakes copy success', async () => {
    expect(
      await copyFollowUpPromptToClipboard('prompt', {
        writeText: vi.fn(async () => undefined)
      })
    ).toBe(true)
    expect(
      await copyFollowUpPromptToClipboard('prompt', {
        writeText: vi.fn(async () => {
          throw new Error('denied')
        })
      })
    ).toBe(false)
    expect(await copyFollowUpPromptToClipboard('prompt', null)).toBe(false)

    const dossier: InstrumentDossierData = {
      symbol: '600519',
      name: 'Kweichow Moutai',
      market: 'CN_A',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'equity_cn',
      assetId: 'asset-600519',
      instrumentId: 'inst-600519',
      watchlistItem: null,
      positionSummary: null,
      assetReview: null,
      signals: [],
      reports: [],
      latestReportDiff: null,
      multiLensConsensus: {
        symbol: '600519',
        market: 'CN_A',
        lensCount: 0,
        consensusState: 'none',
        buyCount: 0,
        watchCount: 0,
        sellCount: 0,
        avgScore: null,
        minScore: null,
        maxScore: null,
        scoreSpread: null,
        signals: []
      },
      matchedIntelItems: []
    }
    const manualHistory: SymbolFollowUpResult[] = [
      {
        symbol: '600519',
        market: 'CN_A',
        question: 'Manual paste prompt check?',
        promptText: 'LOCKED_PROMPT_TEXT',
        answerText: null,
        provider: 'copy_only',
        privacyMode: 'privacy_ratio_only',
        lockedToSymbol: true,
        warnings: [],
        answeredAt: '2026-12-14T04:00:00.000Z'
      }
    ]
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      instrumentDossierRequest: { assetId: 'asset-600519', symbol: '600519', market: 'CN_A' },
      instrumentDossierData: dossier,
      symbolFollowUpHistory: manualHistory,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const html = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(html).toContain('LOCKED_PROMPT_TEXT')
    expect(html).not.toContain('data-testid="followup-copied-badge"')
    expect(html).not.toContain('Locked follow-up prompt copied')
  })

  it('renders all v1.0.1 UI surfaces cleanly in English with zero Han characters or unresolved interpolation slots', () => {
    const han = /\p{Script=Han}/u
    const { accounts, cashBalances, positions, ocrCandidates } = makeHoldingsCanaryFixtures()
    const viewProps = {
      viewScope: 'net_worth' as const,
      groupScopeKey: 'ALL',
      displayCurrency: 'CNY' as const
    }

    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      bootstrapped: true,
      appVersion: '1.0.1',
      appUpdateState: makeUpdateState({
        status: 'ready_to_install',
        sha256Verified: true,
        backupPathBeforeUpgrade: 'D:\\backups\\pre-upgrade.db'
      }),
      autoExecutionState: makeShortTermState({
        liveDispatchDisabledReason: 'SCHEME_A_LIVE_PREVIEW_ONLY',
        useDedicatedPendingOrders: true
      }),
      preTradeImpact: makePreTradeImpact(
        { overallVerdict: 'caution' },
        { reserveWindowDays: 45, fxComplete: false, sellCappedToHolding: true }
      ),
      accounts,
      cashBalances,
      positions,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const surfaces = [
      renderToStaticMarkup(React.createElement(AppUpdateBanner)),
      renderToStaticMarkup(
        React.createElement(AgentDecisionWorkbench, {
          configLoadedOverride: true,
          initialTargetMode: 'single_symbol'
        })
      ),
      renderToStaticMarkup(
        React.createElement(ShortTermTradingView, {
          initialSubTab: 'auto_orders',
          initialRuleKind: 'stop_profit_loss'
        })
      ),
      renderToStaticMarkup(
        React.createElement(PreTradeSimulatorPanel, {
          symbol: 'AAPL',
          market: 'US',
          assetId: 'asset-aapl',
          currency: 'USD',
          initialAction: 'buy',
          initialAmountDraft: '10000'
        })
      ),
      renderToStaticMarkup(
        React.createElement(HoldingsView, {
          ...viewProps,
          initialTab: 'watchlist',
          initialOcrPanelOpen: true,
          initialOcrRawText: '600519 1400\nAAPL 185',
          initialOcrPreviewText: '600519 1400',
          initialOcrCandidates: ocrCandidates
        })
      )
    ]

    for (const html of surfaces) {
      expect(html).not.toMatch(han)
      expect(html).not.toMatch(/\{\{[^}]+\}\}/)
    }
  })
})
