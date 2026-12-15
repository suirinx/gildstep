import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AccountRecord,
  BrokerSyncCommitResult,
  BrokerSyncPreviewResult,
  BrokerSyncStatusSnapshot
} from '../../src/shared/types/domain'
import type { FolioApi } from '../../src/shared/types/ipc'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import {
  createAppStore,
  INITIAL_SECURITY_STATUS,
  useAppStore
} from '../../src/renderer/stores/useAppStore'
import { BrokerSyncSection } from '../../src/renderer/components/settings/BrokerSyncSection'
import { SettingsView } from '../../src/renderer/views/SettingsView'

const originalStoreInitial = { ...useAppStore.getInitialState() }
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /\p{Extended_Pictographic}/u

function applyStoreState(
  patch: Partial<ReturnType<typeof useAppStore.getInitialState>>
): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

function makeBrokerAccounts(withCanary = false): AccountRecord[] {
  return [
    {
      id: 'acc-ibkr',
      name: withCanary ? 'IBKR Private 8362517' : 'IBKR Main Margin',
      institution: withCanary ? 'IBKR-8362517' : 'Interactive Brokers',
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
      name: withCanary ? 'Schwab One 8362517' : 'Schwab One Brokerage',
      institution: 'Charles Schwab',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-us',
      notes: null,
      archived: false
    },
    {
      id: 'acc-firstrade',
      name: withCanary ? 'Firstrade Vault 8362517' : 'Firstrade Cash',
      institution: 'Firstrade',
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

function makeBrokerStatus(options?: {
  safeStorageAvailable?: boolean
  withCanary?: boolean
}): BrokerSyncStatusSnapshot {
  const withCanary = options?.withCanary ?? false
  return {
    safeStorageAvailable: options?.safeStorageAvailable ?? true,
    providers: [
      {
        provider: 'ibkr',
        configured: true,
        supportsApiSync: true,
        targetAccountId: 'acc-ibkr',
        hasTokenOrSecret: true,
        ibkrQueryId: withCanary ? '8362517' : '994210',
        schwabAccountHash: null,
        schwabTokenExpiresAt: null,
        firstradeDropFolderPath: null,
        lastSyncedAt: '2026-12-14T08:15:00.000Z',
        lastSyncSummary: withCanary
          ? 'Imported batch ref 8362517'
          : 'Imported 3 entries (1 skipped)'
      },
      {
        provider: 'schwab',
        configured: true,
        supportsApiSync: true,
        targetAccountId: 'acc-schwab',
        hasTokenOrSecret: true,
        ibkrQueryId: null,
        schwabAccountHash: withCanary ? 'SCHWAB-HASH-8362517' : 'A1B2C3D4HASH',
        schwabTokenExpiresAt: '2026-12-14T09:00:00.000Z',
        firstradeDropFolderPath: null,
        lastSyncedAt: '2026-12-14T07:30:00.000Z',
        lastSyncSummary: 'OAuth2 read-only sync complete'
      },
      {
        provider: 'firstrade',
        configured: false,
        supportsApiSync: false,
        targetAccountId: 'acc-firstrade',
        hasTokenOrSecret: false,
        ibkrQueryId: null,
        schwabAccountHash: null,
        schwabTokenExpiresAt: null,
        firstradeDropFolderPath: withCanary
          ? 'C:\\Users\\Investor\\Documents\\Firstrade-8362517'
          : 'D:\\Exports\\Firstrade',
        lastSyncedAt: null,
        lastSyncSummary: null
      }
    ]
  }
}

function makeBrokerPreview(options?: {
  withCanary?: boolean
  emptyDiffs?: boolean
}): BrokerSyncPreviewResult {
  const withCanary = options?.withCanary ?? false
  const qtyA = withCanary ? 8362517 : 120
  const amtA = withCanary ? 8362517 : 22500
  const cashBroker = withCanary ? 8362517 : 54200
  const cashLocal = withCanary ? 8362000 : 54000
  const cashDelta = cashBroker - cashLocal

  return {
    previewToken: 'preview-tok-v140-1',
    provider: 'ibkr',
    sourceLabel: withCanary
      ? 'C:\\Exports\\ibkr-flex-8362517.xml'
      : 'IBKR Flex Statement (Query 994210)',
    targetAccountId: 'acc-ibkr',
    fetchedAt: '2026-12-14T08:20:00.000Z',
    totalTransactionsParsed: 2,
    newTransactionsCount: 1,
    duplicateTransactionsCount: 1,
    transactions: [
      {
        index: 0,
        tx: {
          externalId: 'ibkr-tx-1001',
          eventDate: '2026-12-12',
          eventType: 'BUY',
          symbol: 'AAPL',
          market: 'US',
          name: 'Apple Inc.',
          currency: 'USD',
          quantityScaled: toScaledQty(qtyA),
          unitPriceScaled: toScaledPrice(187.5),
          grossAmountMinor: toMinorUnits(amtA, 'USD'),
          feeMinor: toMinorUnits(1.25, 'USD'),
          taxMinor: 0,
          notes: withCanary ? 'Flex fill order 8362517' : 'IBKR Flex execution',
          contentFingerprint: 'fp-aapl-buy-1'
        },
        duplicate: false,
        selectedByDefault: true,
        skipReason: null
      },
      {
        index: 1,
        tx: {
          externalId: 'ibkr-tx-1002',
          eventDate: '2026-12-10',
          eventType: 'DIVIDEND',
          symbol: 'MSFT',
          market: 'US',
          name: 'Microsoft Corp.',
          currency: 'USD',
          quantityScaled: null,
          unitPriceScaled: null,
          grossAmountMinor: toMinorUnits(420.5, 'USD'),
          feeMinor: 0,
          taxMinor: toMinorUnits(42.05, 'USD'),
          notes: 'Quarterly cash dividend',
          contentFingerprint: 'fp-msft-div-2'
        },
        duplicate: true,
        selectedByDefault: false,
        skipReason: 'Already imported in ledger (matching content fingerprint).'
      }
    ],
    positionDiffs: options?.emptyDiffs
      ? []
      : [
          {
            symbol: 'AAPL',
            market: 'US',
            name: 'Apple Inc.',
            currency: 'USD',
            brokerQuantityScaled: toScaledQty(qtyA),
            localQuantityScaled: toScaledQty(qtyA),
            deltaQuantityScaled: 0,
            status: 'matched'
          },
          {
            symbol: 'MSFT',
            market: 'US',
            name: 'Microsoft Corp.',
            currency: 'USD',
            brokerQuantityScaled: toScaledQty(250),
            localQuantityScaled: toScaledQty(200),
            deltaQuantityScaled: toScaledQty(50),
            status: 'qty_mismatch'
          },
          {
            symbol: 'NVDA',
            market: 'US',
            name: 'NVIDIA Corp.',
            currency: 'USD',
            brokerQuantityScaled: toScaledQty(35),
            localQuantityScaled: 0,
            deltaQuantityScaled: toScaledQty(35),
            status: 'missing_locally'
          },
          {
            symbol: 'KO',
            market: 'US',
            name: 'Coca-Cola Co.',
            currency: 'USD',
            brokerQuantityScaled: 0,
            localQuantityScaled: toScaledQty(40),
            deltaQuantityScaled: toScaledQty(-40),
            status: 'extra_locally'
          }
        ],
    cashDiffs: options?.emptyDiffs
      ? []
      : [
          {
            currency: 'USD',
            brokerBalanceMinor: toMinorUnits(cashBroker, 'USD'),
            localBalanceMinor: toMinorUnits(cashLocal, 'USD'),
            deltaMinor: toMinorUnits(cashDelta, 'USD'),
            status: 'mismatch'
          },
          {
            currency: 'HKD',
            brokerBalanceMinor: toMinorUnits(18_000, 'HKD'),
            localBalanceMinor: toMinorUnits(18_000, 'HKD'),
            deltaMinor: 0,
            status: 'matched'
          }
        ],
    warnings: [
      withCanary
        ? 'Ignored non-equity option row ref 8362517.'
        : 'Skipped 1 unsupported option assignment row.'
    ]
  }
}

describe('v1.4.0 Wave 2 Track D — Compliant Multi-Broker Sync & Reconciliation Workbench UI', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
    useAppStore.setState({
      ...originalStoreInitial,
      security: INITIAL_SECURITY_STATUS
    })
  })

  it('renders IBKR tab with zero-password notice, 3 provider cards, write-only password token input, API & file CTAs, and safeStorage warning when unavailable', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      accounts: makeBrokerAccounts(),
      brokerSyncStatus: makeBrokerStatus({ safeStorageAvailable: false }),
      brokerSyncPreview: null,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const html = renderToStaticMarkup(
      React.createElement(BrokerSyncSection, { initialProvider: 'ibkr' })
    )
    expect(html).toContain('data-testid="broker-sync-section"')
    expect(html).toContain('data-testid="broker-sync-zero-password-notice"')
    expect(html).toContain('Zero broker passwords stored or scraped')
    expect(html).toContain('data-testid="broker-sync-no-safe-storage-notice"')
    expect(html).toContain('data-testid="broker-provider-tab-ibkr"')
    expect(html).toContain('data-testid="broker-provider-tab-schwab"')
    expect(html).toContain('data-testid="broker-provider-tab-firstrade"')
    expect(html).toContain('Interactive Brokers (IBKR)')
    expect(html).toContain('Charles Schwab')
    expect(html).toContain('Firstrade')
    expect(html).toContain('Configured')
    expect(html).toContain('Not Configured')
    expect(html).toContain('Imported 3 entries (1 skipped)')
    expect(html).toContain('data-testid="broker-sync-target-account"')
    expect(html).toContain('IBKR Main Margin')
    expect(html).toMatch(/type="password"[^>]*data-testid="broker-ibkr-token-input"/)
    expect(html).toMatch(/data-testid="broker-ibkr-query-id-input"[^>]*value="994210"/)
    expect(html).toContain('data-testid="broker-save-config-btn"')
    expect(html).toContain('data-testid="broker-clear-secrets-btn"')
    expect(html).toContain('data-testid="broker-sync-api-btn"')
    expect(html).toContain('data-testid="broker-import-file-btn"')
    expect(html).not.toContain('data-testid="broker-sync-preview-panel"')
  })

  it('renders Charles Schwab tab with write-only OAuth2 password inputs, account hash, OAuth URL builder CTA, and generated URL box', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      accounts: makeBrokerAccounts(),
      brokerSyncStatus: makeBrokerStatus(),
      brokerSyncPreview: null,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const html = renderToStaticMarkup(
      React.createElement(BrokerSyncSection, {
        initialProvider: 'schwab',
        initialSchwabAuthUrl:
          'https://api.schwabapi.com/v1/oauth/authorize?client_id=test&redirect_uri=https%3A%2F%2F127.0.0.1%3A8182%2Fcallback'
      })
    )
    expect(html).toContain('data-testid="broker-provider-panel-schwab"')
    expect(html).toMatch(/type="password"[^>]*data-testid="broker-schwab-client-id-input"/)
    expect(html).toMatch(/type="password"[^>]*data-testid="broker-schwab-client-secret-input"/)
    expect(html).toMatch(/type="password"[^>]*data-testid="broker-schwab-refresh-token-input"/)
    expect(html).toMatch(/data-testid="broker-schwab-account-hash-input"[^>]*value="A1B2C3D4HASH"/)
    expect(html).toContain('data-testid="broker-schwab-build-auth-btn"')
    expect(html).toContain('Build Schwab OAuth2 URL')
    expect(html).toContain('data-testid="broker-schwab-auth-url-box"')
    expect(html).toContain('https://api.schwabapi.com/v1/oauth/authorize')
    expect(html).toContain('data-testid="broker-sync-api-btn"')
    expect(html).toContain('data-testid="broker-import-file-btn"')
    expect(html).toContain('data-testid="broker-clear-secrets-btn"')
  })

  it('renders Firstrade tab with amber no-API notice, drop-folder controls, scan & file import CTAs, and omits official API button', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      accounts: makeBrokerAccounts(),
      brokerSyncStatus: makeBrokerStatus(),
      brokerSyncPreview: null,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const html = renderToStaticMarkup(
      React.createElement(BrokerSyncSection, { initialProvider: 'firstrade' })
    )
    expect(html).toContain('data-testid="broker-provider-panel-firstrade"')
    expect(html).toContain('data-testid="broker-firstrade-no-api-notice"')
    expect(html).toContain('Firstrade does not offer a public retail read-only API')
    expect(html).toMatch(/data-testid="broker-firstrade-folder-input"[^>]*value="D:\\Exports\\Firstrade"/)
    expect(html).toContain('data-testid="broker-pick-folder-btn"')
    expect(html).toContain('data-testid="broker-scan-folder-btn"')
    expect(html).toContain('data-testid="broker-import-file-btn"')
    expect(html).not.toContain('data-testid="broker-sync-api-btn"')
    expect(html).not.toContain('data-testid="broker-clear-secrets-btn"')
  })

  it('renders Unified Reconciliation Preview panel with selectable transactions, auto-unchecked duplicates, all 4 position diff statuses, cash diffs, calibration checkbox, and Commit CTA', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      accounts: makeBrokerAccounts(),
      brokerSyncStatus: makeBrokerStatus(),
      brokerSyncPreview: makeBrokerPreview(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const html = renderToStaticMarkup(React.createElement(BrokerSyncSection))
    expect(html).toContain('data-testid="broker-sync-preview-panel"')
    expect(html).toContain('Broker Reconciliation Preview')
    expect(html).toContain('New entries: 1')
    expect(html).toContain('Duplicates skipped: 1')
    expect(html).toContain('data-testid="broker-preview-warnings"')
    expect(html).toContain('Skipped 1 unsupported option assignment row.')

    // Transactions: row 0 checked, row 1 duplicate unchecked & disabled
    expect(html).toContain('data-testid="broker-preview-transactions-table"')
    expect(html).toMatch(/data-testid="broker-preview-tx-checkbox-0"[^>]*checked=""/)
    expect(html).toMatch(/data-testid="broker-preview-tx-checkbox-1"[^>]*disabled=""/)
    expect(html).not.toMatch(/data-testid="broker-preview-tx-checkbox-1"[^>]*checked=""/)
    expect(html).toContain('USD 22,500.00')
    expect(html).toContain('Exact duplicates')
    expect(html).toContain('Ready to import')

    // Position quantity diffs (all 4 badges)
    expect(html).toContain('data-testid="broker-preview-pos-diffs"')
    expect(html).toContain('data-testid="broker-pos-diff-AAPL"')
    expect(html).toContain('data-diff-status="matched"')
    expect(html).toContain('Matched')
    expect(html).toContain('data-testid="broker-pos-diff-MSFT"')
    expect(html).toContain('data-diff-status="qty_mismatch"')
    expect(html).toContain('Mismatch')
    expect(html).toContain('+50')
    expect(html).toContain('data-testid="broker-pos-diff-NVDA"')
    expect(html).toContain('data-diff-status="missing_locally"')
    expect(html).toContain('Missing Locally')
    expect(html).toContain('data-testid="broker-pos-diff-KO"')
    expect(html).toContain('data-diff-status="extra_locally"')
    expect(html).toContain('Extra Locally')

    // Cash balance diffs
    expect(html).toContain('data-testid="broker-preview-cash-diffs"')
    expect(html).toContain('data-testid="broker-cash-diff-USD"')
    expect(html).toContain('USD 54,200.00')
    expect(html).toContain('USD 54,000.00')
    expect(html).toContain('+USD 200.00')
    expect(html).toContain('data-testid="broker-cash-diff-HKD"')
    expect(html).toContain('HKD 18,000.00')

    // Calibration & Commit / Discard CTAs
    expect(html).toContain('data-testid="broker-apply-cash-calibration-checkbox"')
    expect(html).toContain('Apply cash balance checkpoints for mismatched currencies')
    expect(html).toContain('data-testid="broker-commit-selected-btn"')
    expect(html).toContain('Commit Selected Entries (1)')
    expect(html).toContain('data-testid="broker-clear-preview-btn"')

    // Empty diffs state
    applyStoreState({ brokerSyncPreview: makeBrokerPreview({ emptyDiffs: true }) })
    const emptyDiffsHtml = renderToStaticMarkup(React.createElement(BrokerSyncSection))
    expect(emptyDiffsHtml).toContain('No discrepancies detected.')
  })

  it('strictly masks 8362517 canary across account names, drop-folder paths, query/hash IDs, transaction amounts/quantities/notes, position quantities, and cash diffs under Privacy Blur', () => {
    const accounts = makeBrokerAccounts(true)
    const status = makeBrokerStatus({ withCanary: true })
    const preview = makeBrokerPreview({ withCanary: true })

    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      accounts,
      brokerSyncStatus: status,
      brokerSyncPreview: preview,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const unmaskedIbkr = renderToStaticMarkup(
      React.createElement(BrokerSyncSection, { initialProvider: 'ibkr' })
    )
    const unmaskedFirstrade = renderToStaticMarkup(
      React.createElement(BrokerSyncSection, { initialProvider: 'firstrade' })
    )
    expect(unmaskedIbkr).toContain('IBKR Private 8362517')
    expect(unmaskedIbkr).toContain('8,362,517')
    expect(unmaskedIbkr).toContain('USD 8,362,517.00')
    expect(unmaskedFirstrade).toContain('Firstrade-8362517')

    // Enable Privacy Blur: ZERO 8362517 or 8,362,517 may leak across any provider tab or SettingsView
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })

    const maskedSurfaces = [
      renderToStaticMarkup(React.createElement(BrokerSyncSection, { initialProvider: 'ibkr' })),
      renderToStaticMarkup(
        React.createElement(BrokerSyncSection, {
          initialProvider: 'schwab',
          initialSchwabAuthUrl: 'https://api.schwabapi.com/v1/oauth/authorize?state=8362517'
        })
      ),
      renderToStaticMarkup(
        React.createElement(BrokerSyncSection, { initialProvider: 'firstrade' })
      )
    ]

    for (const html of maskedSurfaces) {
      expect(html).toContain('••••••')
      expect(html).not.toContain('8362517')
      expect(html).not.toContain('8,362,517')
      expect(html).not.toContain('IBKR Private')
      expect(html).not.toContain('Firstrade Vault')
      expect(html).not.toContain('SCHWAB-HASH')
    }
    expect(maskedSurfaces[2]).toContain('data-testid="broker-firstrade-folder-masked"')
    expect(maskedSurfaces[2]).not.toContain('data-testid="broker-firstrade-folder-input"')
  })

  it('integrates BrokerSyncSection cleanly inside SettingsView without leaking canaries under Privacy Blur', () => {
    const props = {
      viewScope: 'net_worth' as const,
      groupScopeKey: 'ALL',
      displayCurrency: 'CNY' as const
    }
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      uiExperienceMode: 'pro',
      accounts: makeBrokerAccounts(true),
      brokerSyncStatus: makeBrokerStatus({ withCanary: true }),
      brokerSyncPreview: makeBrokerPreview({ withCanary: true }),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const settingsHtml = renderToStaticMarkup(React.createElement(SettingsView, props))
    expect(settingsHtml).toContain('data-testid="broker-sync-section"')
    expect(settingsHtml).toContain('data-testid="broker-sync-preview-panel"')
    expect(settingsHtml).toContain('Multi-Broker Read-Only Sync &amp; Reconciliation')

    // Under Privacy Blur, broker sync inside SettingsView must not leak numeric balances or folder paths
    applyStoreState({
      uiExperienceMode: 'pro',
      accounts: makeBrokerAccounts(false),
      brokerSyncStatus: makeBrokerStatus({ withCanary: true }),
      brokerSyncPreview: makeBrokerPreview({ withCanary: true }),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedSettingsHtml = renderToStaticMarkup(React.createElement(SettingsView, props))
    expect(maskedSettingsHtml).toContain('data-testid="broker-sync-section"')
    expect(maskedSettingsHtml).not.toContain('8362517')
    expect(maskedSettingsHtml).not.toContain('8,362,517')
  })

  it('wires all brokerSync store actions (load, updateConfig, pickFolder, fetchPreview, commitPreview, clearPreview, buildSchwabAuthUrl)', async () => {
    const status = makeBrokerStatus()
    const preview = makeBrokerPreview()
    const commitResult: BrokerSyncCommitResult = {
      provider: 'ibkr',
      targetAccountId: 'acc-ibkr',
      importedTxCount: 1,
      skippedCount: 1,
      calibratedCurrencies: ['USD'],
      syncedAt: '2026-12-14T08:25:00.000Z'
    }

    const api = {
      getBrokerSyncStatus: vi.fn(async () => ({ ok: true as const, data: status })),
      updateBrokerSyncConfig: vi.fn(async () => ({ ok: true as const, data: status })),
      pickBrokerDropFolder: vi.fn(async () => ({
        ok: true as const,
        data: { canceled: false, folderPath: 'D:\\Exports\\Firstrade' }
      })),
      fetchBrokerSyncPreview: vi.fn(async () => ({ ok: true as const, data: preview })),
      commitBrokerSyncPreview: vi.fn(async () => ({ ok: true as const, data: commitResult })),
      buildSchwabAuthUrl: vi.fn(async () => ({
        ok: true as const,
        data: {
          authUrl: 'https://api.schwabapi.com/v1/oauth/authorize?client_id=abc',
          redirectUri: 'https://127.0.0.1:8182/callback'
        }
      }))
    }

    const store = createAppStore(() => api as unknown as FolioApi)

    const statusRes = await store.getState().loadBrokerSyncStatus()
    expect(statusRes?.ok).toBe(true)
    expect(store.getState().brokerSyncStatus?.providers).toHaveLength(3)

    const cfgRes = await store.getState().updateBrokerSyncConfig({
      provider: 'ibkr',
      targetAccountId: 'acc-ibkr',
      ibkrQueryId: '994210',
      ibkrFlexToken: 'secret-token'
    })
    expect(cfgRes?.ok).toBe(true)
    expect(api.updateBrokerSyncConfig).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'ibkr', ibkrQueryId: '994210' })
    )

    const folderRes = await store.getState().pickBrokerDropFolder()
    expect(folderRes?.ok && folderRes.data.folderPath).toBe('D:\\Exports\\Firstrade')

    const authRes = await store.getState().buildSchwabAuthUrl()
    expect(authRes?.ok && authRes.data.authUrl).toContain('api.schwabapi.com')

    const previewRes = await store.getState().fetchBrokerSyncPreview({
      provider: 'ibkr',
      targetAccountId: 'acc-ibkr'
    })
    expect(previewRes?.ok).toBe(true)
    expect(store.getState().brokerSyncPreview?.previewToken).toBe('preview-tok-v140-1')

    store.getState().clearBrokerSyncPreview()
    expect(store.getState().brokerSyncPreview).toBeNull()

    await store.getState().fetchBrokerSyncPreview({
      provider: 'ibkr',
      targetAccountId: 'acc-ibkr',
      pickFile: true
    })
    expect(store.getState().brokerSyncPreview).not.toBeNull()

    const commitRes = await store.getState().commitBrokerSyncPreview({
      previewToken: 'preview-tok-v140-1',
      selectedTxIndices: [0],
      applyCashCalibration: true
    })
    expect(commitRes?.ok && commitRes.data.importedTxCount).toBe(1)
    expect(store.getState().brokerSyncPreview).toBeNull()
  })

  it('renders cleanly in English (zero Han, zero Emoji, zero unresolved slots) and Simplified Chinese (zero Emoji, zero unresolved slots) across all 3 tabs and preview', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      accounts: makeBrokerAccounts(),
      brokerSyncStatus: makeBrokerStatus({ safeStorageAvailable: false }),
      brokerSyncPreview: makeBrokerPreview(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const enSurfaces = [
      renderToStaticMarkup(React.createElement(BrokerSyncSection, { initialProvider: 'ibkr' })),
      renderToStaticMarkup(React.createElement(BrokerSyncSection, { initialProvider: 'schwab' })),
      renderToStaticMarkup(React.createElement(BrokerSyncSection, { initialProvider: 'firstrade' }))
    ]
    for (const html of enSurfaces) {
      expect(html).not.toMatch(HAN_RE)
      expect(html).not.toMatch(EMOJI_RE)
      expect(html).not.toMatch(/\{\{[^}]+\}\}/)
    }

    applyStoreState({
      localeState: { preference: 'zh-CN', resolvedLocale: 'zh-CN', systemLocale: 'zh-CN' }
    })
    setRendererLocale('zh-CN')

    const zhIbkr = renderToStaticMarkup(
      React.createElement(BrokerSyncSection, { initialProvider: 'ibkr' })
    )
    const zhSchwab = renderToStaticMarkup(
      React.createElement(BrokerSyncSection, { initialProvider: 'schwab' })
    )
    const zhFirstrade = renderToStaticMarkup(
      React.createElement(BrokerSyncSection, { initialProvider: 'firstrade' })
    )

    for (const html of [zhIbkr, zhSchwab, zhFirstrade]) {
      expect(html).not.toMatch(EMOJI_RE)
      expect(html).not.toMatch(/\{\{[^}]+\}\}/)
    }
    expect(zhIbkr).toContain('多券商合规只读同步与对账中心')
    expect(zhIbkr).toContain('零券商密码存储、零抓屏爬虫')
    expect(zhIbkr).toContain('持仓数量核对差异')
    expect(zhIbkr).toContain('多币种现金余额差异')
    expect(zhIbkr).toContain('确认入账所选流水')
    expect(zhSchwab).toContain('生成嘉信 OAuth2 授权链接')
    expect(zhFirstrade).toContain('第一证券暂未向个人投资者开放官方只读 API')
    expect(zhFirstrade).toContain('扫描投递目录')
  })
})
