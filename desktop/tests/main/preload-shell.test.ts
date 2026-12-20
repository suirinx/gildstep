import fs from 'node:fs'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS, IPC_EVENTS, type FolioApi } from '../../src/shared/types/ipc'
import type { FolioStoragePaths } from '../../src/main/db/engine'
import { resolveStoragePaths } from '../../src/main/db/profiles'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import { SecurityGuard } from '../../src/main/security/guard'
import { McpService } from '../../src/main/services/mcp/mcpService'
import { readStdioBridgeConfig } from '../../src/main/services/mcp/stdioBridge'

// Hoisted Electron mocks for preload unit test in Node environment
const { exposedApis, mockIpcListeners, mockInvoke, mockIpcRenderer } = vi.hoisted(() => {
  const exposed: Record<string, unknown> = {}
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const invoke = vi.fn(async (channel: string, ...args: unknown[]) => ({
    ok: true,
    data: { channel, args }
  }))
  const ipcRenderer = {
    invoke,
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      const set = listeners.get(channel) ?? new Set()
      set.add(listener)
      listeners.set(channel, set)
    }),
    removeListener: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      listeners.get(channel)?.delete(listener)
    })
  }
  return {
    exposedApis: exposed,
    mockIpcListeners: listeners,
    mockInvoke: invoke,
    mockIpcRenderer: ipcRenderer
  }
})

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: vi.fn((key: string, api: unknown) => {
      exposedApis[key] = api
    })
  },
  ipcRenderer: mockIpcRenderer,
  BrowserWindow: vi.fn(),
  Menu: { buildFromTemplate: vi.fn((tpl: unknown) => tpl) },
  Tray: vi.fn(),
  nativeImage: {
    createFromPath: vi.fn(() => ({ isEmpty: () => true })),
    createEmpty: vi.fn(() => ({}))
  },
  nativeTheme: { shouldUseDarkColors: false },
  powerMonitor: {
    on: vi.fn(),
    removeListener: vi.fn(),
    getSystemIdleTime: vi.fn(() => 0)
  }
}))

import { createFolioApi } from '../../src/preload/index'
import {
  attachCspHeaderPolicy,
  buildContentSecurityPolicy,
  buildTrayMenuTemplate,
  isAllowedExplorerPath,
  resolveExplorerTargetPath,
  wirePowerAndIdleLock,
  type PowerMonitorLike
} from '../../src/main/window/desktopShell'

describe('Preload bridge (sandboxed window.folioApi)', () => {
  afterEach(() => {
    mockInvoke.mockClear()
    mockIpcRenderer.on.mockClear()
    mockIpcRenderer.removeListener.mockClear()
    mockIpcListeners.clear()
  })

  it('exposes window.folioApi via contextBridge and maps EVERY FolioApi invoke method to its exact IPC_CHANNELS constant', async () => {
    expect(exposedApis.folioApi).toBeDefined()
    const api = createFolioApi(mockIpcRenderer)

    const methodChannelPairs: Array<[keyof FolioApi, string, unknown[]]> = [
      // App & Profiles
      ['ping', IPC_CHANNELS.APP_PING, []],
      ['getLocale', IPC_CHANNELS.APP_GET_LOCALE, []],
      ['setLocale', IPC_CHANNELS.APP_SET_LOCALE, ['en']],
      ['getBootstrapState', IPC_CHANNELS.APP_GET_BOOTSTRAP, []],
      ['getSettings', IPC_CHANNELS.APP_GET_SETTINGS, []],
      ['updateSettings', IPC_CHANNELS.APP_UPDATE_SETTINGS, [{ theme: 'dark' }]],
      ['switchProfile', IPC_CHANNELS.APP_SWITCH_PROFILE, ['demo']],
      ['resetDemoProfile', IPC_CHANNELS.APP_RESET_DEMO, []],
      // Security & Device Lock
      ['getSecurityStatus', IPC_CHANNELS.SECURITY_GET_STATUS, []],
      ['setupPin', IPC_CHANNELS.SECURITY_SETUP_PIN, [{ pin: '123456' }]],
      ['verifyPin', IPC_CHANNELS.SECURITY_VERIFY_PIN, [{ pin: '123456' }]],
      ['changePin', IPC_CHANNELS.SECURITY_CHANGE_PIN, [{ currentPin: '123456', newPin: '654321' }]],
      ['disablePin', IPC_CHANNELS.SECURITY_DISABLE_PIN, [{ currentPin: '654321' }]],
      ['lock', IPC_CHANNELS.SECURITY_LOCK, []],
      ['setPrivacyBlur', IPC_CHANNELS.SECURITY_SET_PRIVACY_BLUR, [{ enabled: true }]],
      ['resetCorruptedLockConfig', IPC_CHANNELS.SECURITY_RESET_CORRUPTED_LOCK, [{ confirmPhrase: 'RESET LOCK' }]],
      // Portfolio
      ['getOverview', IPC_CHANNELS.PORTFOLIO_GET_OVERVIEW, [{ scope: 'investment' }]],
      ['listGroups', IPC_CHANNELS.PORTFOLIO_LIST_GROUPS, []],
      ['upsertGroup', IPC_CHANNELS.PORTFOLIO_UPSERT_GROUP, [{ name: 'Core', scope: 'investment', color: '#1d4ed8' }]],
      ['deleteGroup', IPC_CHANNELS.PORTFOLIO_DELETE_GROUP, [{ id: 'g1' }]],
      ['listAccounts', IPC_CHANNELS.PORTFOLIO_LIST_ACCOUNTS, [{ includeArchived: false }]],
      ['upsertAccount', IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, [{ name: 'A' }]],
      ['archiveAccount', IPC_CHANNELS.PORTFOLIO_ARCHIVE_ACCOUNT, [{ id: 'a1', archived: true }]],
      ['listAssets', IPC_CHANNELS.PORTFOLIO_LIST_ASSETS, [{ includeArchived: false }]],
      ['upsertAsset', IPC_CHANNELS.PORTFOLIO_UPSERT_ASSET, [{ symbol: '600519' }]],
      ['archiveAsset', IPC_CHANNELS.PORTFOLIO_ARCHIVE_ASSET, [{ id: 'ast1', archived: true }]],
      ['listPositions', IPC_CHANNELS.PORTFOLIO_LIST_POSITIONS, [{ scope: 'investment' }]],
      ['listCashBalances', IPC_CHANNELS.PORTFOLIO_LIST_CASH_BALANCES, [{ asOfDate: '2026-12-11' }]],
      ['createSnapshot', IPC_CHANNELS.PORTFOLIO_CREATE_SNAPSHOT, [{ snapshotDate: '2026-12-11' }]],
      ['getTwrSeries', IPC_CHANNELS.PORTFOLIO_GET_TWR_SERIES, [{ scope: 'investment' }]],
      // Ledger
      ['listEvents', IPC_CHANNELS.LEDGER_LIST_EVENTS, [{ limit: 50 }]],
      ['listPendingFundSubscriptions', IPC_CHANNELS.LEDGER_LIST_PENDING_FUNDS, []],
      ['recordTrade', IPC_CHANNELS.LEDGER_RECORD_TRADE, [{ eventType: 'BUY' }]],
      ['recordCalibration', IPC_CHANNELS.LEDGER_RECORD_CALIBRATION, [{ assetId: 'a1' }]],
      ['recordCashCheckpoint', IPC_CHANNELS.LEDGER_RECORD_CASH_CHECKPOINT, [{ accountId: 'acc1' }]],
      ['confirmPendingFund', IPC_CHANNELS.LEDGER_CONFIRM_PENDING_FUND, [{ pendingEventId: 'e1' }]],
      ['reverseEvent', IPC_CHANNELS.LEDGER_REVERSE_EVENT, [{ eventId: 'e1' }]],
      // Obligations (non-card recurring)
      ['listRecurringObligations', IPC_CHANNELS.OBLIGATIONS_LIST_RECURRING, []],
      ['upsertRecurringObligation', IPC_CHANNELS.OBLIGATIONS_UPSERT_RECURRING, [{ name: 'DCA' }]],
      ['listObligationInstances', IPC_CHANNELS.OBLIGATIONS_LIST_INSTANCES, [{ cycleKey: '2026-12' }]],
      ['updateObligationInstance', IPC_CHANNELS.OBLIGATIONS_UPDATE_INSTANCE, [{ instanceId: 'i1' }]],
      ['listRepaymentPayments', IPC_CHANNELS.OBLIGATIONS_LIST_PAYMENTS, [{ statementId: 's1' }]],
      ['recordRepayment', IPC_CHANNELS.OBLIGATIONS_RECORD_REPAYMENT, [{ idempotencyKey: 'k1' }]],
      ['reverseRepayment', IPC_CHANNELS.OBLIGATIONS_REVERSE_REPAYMENT, [{ paymentId: 'p1' }]],
      ['getCashMetrics', IPC_CHANNELS.OBLIGATIONS_GET_CASH_METRICS, [{ windowDays: 30 }]],
      // Rebalance
      ['getRebalanceTarget', IPC_CHANNELS.REBALANCE_GET_TARGET, [{ groupScopeKey: 'ALL', targetLevel: 'asset_class' }]],
      ['saveRebalanceTarget', IPC_CHANNELS.REBALANCE_SAVE_TARGET, [{ groupScopeKey: 'ALL' }]],
      ['simulateRebalancePlan', IPC_CHANNELS.REBALANCE_SIMULATE_PLAN, [{ groupScopeKey: 'ALL' }]],
      // Quotes & FX
      ['refreshQuotesNow', IPC_CHANNELS.QUOTES_REFRESH_NOW, []],
      ['listQuotes', IPC_CHANNELS.QUOTES_LIST, []],
      ['setManualQuoteOverride', IPC_CHANNELS.QUOTES_SET_MANUAL_OVERRIDE, [{ assetId: 'a1', priceScaled: 1000000 }]],
      ['clearManualQuoteOverride', IPC_CHANNELS.QUOTES_CLEAR_MANUAL_OVERRIDE, [{ assetId: 'a1' }]],
      ['listFxRates', IPC_CHANNELS.QUOTES_LIST_FX, []],
      ['setManualFxOverride', IPC_CHANNELS.QUOTES_SET_MANUAL_FX_OVERRIDE, [{ pair: 'USD/CNY', rateMicros: 7200000 }]],
      ['testProxy', IPC_CHANNELS.QUOTES_TEST_PROXY, [{ mode: 'direct', protocol: 'http', host: '', port: 0 }]],
      // Journals
      ['listJournals', IPC_CHANNELS.JOURNAL_LIST, [{ strategyTag: 'value' }]],
      ['upsertJournal', IPC_CHANNELS.JOURNAL_UPSERT, [{ eventId: 'e1', thesis: 'Hold' }]],
      // Alerts
      ['listAlertRules', IPC_CHANNELS.ALERTS_LIST_RULES, []],
      ['upsertAlertRule', IPC_CHANNELS.ALERTS_UPSERT_RULE, [{ name: 'Drop' }]],
      ['deleteAlertRule', IPC_CHANNELS.ALERTS_DELETE_RULE, [{ id: 'r1' }]],
      ['listAlertEvents', IPC_CHANNELS.ALERTS_LIST_EVENTS, [{ limit: 20 }]],
      ['acknowledgeAlertEvent', IPC_CHANNELS.ALERTS_ACK_EVENT, [{ id: 'ae1', status: 'acknowledged' }]],
      ['evaluateAlertsNow', IPC_CHANNELS.ALERTS_EVALUATE_NOW, []],
      // Backup, Recovery & Reports
      ['listBackups', IPC_CHANNELS.BACKUP_LIST, []],
      ['createAutoSnapshot', IPC_CHANNELS.BACKUP_CREATE_AUTO, []],
      ['exportEncryptedBackup', IPC_CHANNELS.BACKUP_EXPORT_ENCRYPTED, [{ passphrase: 'secret' }]],
      ['restoreFromBackupFile', IPC_CHANNELS.BACKUP_RESTORE_FROM_FILE, [{ filePath: 'a.db' }]],
      ['getDbHealth', IPC_CHANNELS.BACKUP_GET_DB_HEALTH, []],
      ['retryOpenDatabase', IPC_CHANNELS.BACKUP_RETRY_OPEN, []],
      ['exportMonthlyReport', IPC_CHANNELS.BACKUP_EXPORT_MONTHLY_REPORT, [{ scope: 'net_worth' }]],
      // CSV, Paste, Presets & Import Rules
      ['pickAndPreviewCsv', IPC_CHANNELS.CSV_PICK_AND_PREVIEW, [{ fileHandle: 'h-1' }]],
      ['previewPasteCsv', IPC_CHANNELS.CSV_PREVIEW_PASTE, [{ rawText: 'date\ttype\n2026-12-01\tDEPOSIT' }]],
      ['revalidateCsvPreview', IPC_CHANNELS.CSV_REVALIDATE_PREVIEW, [{ previewToken: 'tok-1' }]],
      ['commitCsvImport', IPC_CHANNELS.CSV_COMMIT_IMPORT, [{ rows: [], linkCashAccount: true }]],
      ['exportLedgerCsv', IPC_CHANNELS.CSV_EXPORT_LEDGER, [{ limit: 100 }]],
      ['listImportRules', IPC_CHANNELS.IMPORT_RULES_LIST, [{ enabledOnly: true }]],
      [
        'createImportRule',
        IPC_CHANNELS.IMPORT_RULES_CREATE,
        [{ name: 'R1', matchField: 'note', matchOperator: 'contains', pattern: '红利税' }]
      ],
      ['updateImportRule', IPC_CHANNELS.IMPORT_RULES_UPDATE, [{ id: 'ir-1', enabled: false }]],
      ['deleteImportRule', IPC_CHANNELS.IMPORT_RULES_DELETE, [{ id: 'ir-1' }]],
      // Quick Monthly Check-in
      ['getQuickCheckinDraft', IPC_CHANNELS.CHECKIN_GET_DRAFT, [{ asOfDate: '2026-12-11' }]],
      [
        'commitQuickCheckinBatch',
        IPC_CHANNELS.CHECKIN_COMMIT_BATCH,
        [
          {
            asOfDate: '2026-12-11',
            expectedGeneration: 0,
            idempotencyKey: 'ck-1',
            cashUpdates: [],
            calibrationUpdates: [],
            cardUpdates: [],
            takeSnapshotAfter: false
          }
        ]
      ],
      // Cross-Account Shared Instruments & Forward Observations
      ['listInstruments', IPC_CHANNELS.INSTRUMENTS_LIST, [{ market: 'CN_A', search: '600519' }]],
      [
        'listInstrumentObservations',
        IPC_CHANNELS.INSTRUMENTS_LIST_OBSERVATIONS,
        [{ instrumentId: 'inst-1', limit: 30 }]
      ],
      // Benchmarks & v0.3 Analytics Workbench (Schema v4)
      ['listBenchmarks', IPC_CHANNELS.BENCHMARKS_LIST, [{ includeInactive: false }]],
      [
        'createBlendBenchmark',
        IPC_CHANNELS.BENCHMARKS_CREATE_BLEND,
        [
          {
            name: '60/40 Blend',
            currency: 'CNY',
            components: [
              { benchmarkId: 'bm-csi300', weightBps: 6000 },
              { benchmarkId: 'bm-gold-cn', weightBps: 4000 }
            ],
            rebalanceFreq: 'quarterly'
          }
        ]
      ],
      ['deleteBenchmark', IPC_CHANNELS.BENCHMARKS_DELETE, [{ id: 'bm-custom-1' }]],
      [
        'importBenchmarkPoints',
        IPC_CHANNELS.BENCHMARKS_IMPORT_POINTS,
        [
          {
            benchmarkId: 'bm-cpi-cn',
            points: [{ pointDate: '2026-11-30', valueScaled: 101_500_000, source: 'manual' }]
          }
        ]
      ],
      ['refreshBenchmarks', IPC_CHANNELS.BENCHMARKS_REFRESH, [{ benchmarkIds: ['bm-csi300'] }]],
      [
        'getBenchmarkComparison',
        IPC_CHANNELS.ANALYTICS_GET_BENCHMARK_COMPARISON,
        [{ benchmarkId: 'bm-csi300', scope: 'investment', groupScopeKey: 'ALL' }]
      ],
      [
        'getBuyAndHoldComparison',
        IPC_CHANNELS.ANALYTICS_GET_BUY_AND_HOLD,
        [{ scope: 'investment', groupScopeKey: 'ALL' }]
      ],
      [
        'getHeatmapAndRisk',
        IPC_CHANNELS.ANALYTICS_GET_HEATMAP_AND_RISK,
        [{ scope: 'investment', riskFreeRateAnnualBps: 200 }]
      ],
      [
        'getHoldingContributions',
        IPC_CHANNELS.ANALYTICS_GET_CONTRIBUTIONS,
        [{ scope: 'investment', fromDate: '2026-01-01', toDate: '2026-12-11' }]
      ],
      [
        'getSankeyAndXray',
        IPC_CHANNELS.ANALYTICS_GET_SANKEY_AND_XRAY,
        [{ scope: 'net_worth', asOfDate: '2026-12-11' }]
      ],
      [
        'getAssetReview',
        IPC_CHANNELS.ANALYTICS_GET_ASSET_REVIEW,
        [{ assetId: 'ast-1', splitAdjusted: true }]
      ],
      // v0.4 Income, Taxonomy, Watchlist & Look-Through (Schema v5)
      [
        'getIncomeCalendar',
        IPC_CHANNELS.INCOME_GET_CALENDAR,
        [{ asOfDate: '2026-12-11', scope: 'investment', defaultTaxPreset: 'us_w8ben_10' }]
      ],
      [
        'createIncomeAnnouncement',
        IPC_CHANNELS.INCOME_CREATE_ANNOUNCEMENT,
        [
          {
            assetId: 'ast-1',
            kind: 'dividend',
            payDate: '2027-01-15',
            estimatedTotalGrossMinor: 50_000,
            currency: 'CNY'
          }
        ]
      ],
      ['deleteIncomeAnnouncement', IPC_CHANNELS.INCOME_DELETE_ANNOUNCEMENT, [{ id: 'ann-1' }]],
      [
        'recordTaxAdjustment',
        IPC_CHANNELS.INCOME_RECORD_TAX_ADJUSTMENT,
        [
          {
            originalDividendEventId: 'ev-div-1',
            eventDate: '2026-12-11',
            adjustmentKind: 'refund',
            amountMinor: 200,
            currency: 'USD',
            txFxRateMicros: 7_200_000,
            linkedCashAccountId: 'acc-1'
          }
        ]
      ],
      ['listTaxonomies', IPC_CHANNELS.TAXONOMY_LIST, []],
      [
        'createTaxonomyDimension',
        IPC_CHANNELS.TAXONOMY_CREATE_DIMENSION,
        [{ code: 'risk_tier', name: '风险等级', kind: 'allocation' }]
      ],
      [
        'createTaxonomyNode',
        IPC_CHANNELS.TAXONOMY_CREATE_NODE,
        [{ dimensionId: 'dim-1', code: 'core', name: '核心资产', color: '#1d4ed8' }]
      ],
      [
        'setAssetTaxonomyAssignments',
        IPC_CHANNELS.TAXONOMY_SET_ASSIGNMENTS,
        [{ assetId: 'ast-1', dimensionId: 'dim-1', assignments: [{ nodeId: 'n-1', weightBps: 10000 }] }]
      ],
      [
        'getTaxonomyBreakdown',
        IPC_CHANNELS.TAXONOMY_GET_BREAKDOWN,
        [{ dimensionId: 'dim-1', scope: 'investment' }]
      ],
      [
        'simulateTaxonomyRebalance',
        IPC_CHANNELS.TAXONOMY_SIMULATE_REBALANCE,
        [
          {
            dimensionId: 'dim-1',
            targetWeightsBps: { 'n-1': 6000, 'n-2': 4000 },
            fundingMode: 'portfolio_cash'
          }
        ]
      ],
      ['listWatchlist', IPC_CHANNELS.WATCHLIST_LIST, []],
      [
        'addWatchlistItem',
        IPC_CHANNELS.WATCHLIST_ADD,
        [
          {
            market: 'CN_A',
            symbol: '600519',
            name: '贵州茅台',
            currency: 'CNY',
            priceUnit: 'share',
            assetClass: 'equity_cn',
            targetBuyPriceScaled: 1_400_000_000
          }
        ]
      ],
      [
        'updateWatchlistItem',
        IPC_CHANNELS.WATCHLIST_UPDATE,
        [{ id: 'wl-1', targetBuyPriceScaled: 1_350_000_000 }]
      ],
      ['removeWatchlistItem', IPC_CHANNELS.WATCHLIST_REMOVE, [{ id: 'wl-1' }]],
      ['refreshWatchlistQuotes', IPC_CHANNELS.WATCHLIST_REFRESH_QUOTES, [{ ids: ['wl-1'] }]],
      [
        'listFundDisclosures',
        IPC_CHANNELS.LOOKTHROUGH_LIST_DISCLOSURES,
        [{ fundSymbol: '510300' }]
      ],
      [
        'importFundDisclosure',
        IPC_CHANNELS.LOOKTHROUGH_IMPORT_DISCLOSURE,
        [
          {
            fundSymbol: '510300',
            fundName: '沪深300ETF',
            reportPeriod: '2026Q3',
            disclosedAt: '2026-10-25',
            holdings: [
              {
                rank: 1,
                underlyingSymbol: '600519',
                underlyingName: '贵州茅台',
                market: 'CN_A',
                weightBps: 800
              }
            ]
          }
        ]
      ],
      ['refreshFundDisclosure', IPC_CHANNELS.LOOKTHROUGH_REFRESH_FUND, [{ fundSymbol: '510300' }]],
      [
        'computeLookthrough',
        IPC_CHANNELS.LOOKTHROUGH_COMPUTE,
        [{ scope: 'investment', asOfDate: '2026-12-11' }]
      ],
      // v0.5 Market Intel, KOL Sandbox, Privacy-Safe Share Card, OCR, Local MCP & Emergency Kit (Schema v6)
      ['listIntelFeeds', IPC_CHANNELS.INTEL_LIST_FEEDS, []],
      [
        'addCustomIntelFeed',
        IPC_CHANNELS.INTEL_ADD_CUSTOM_FEED,
        [{ name: 'SEC Press', url: 'https://www.sec.gov/news/pressreleases.rss', region: 'global' }]
      ],
      ['toggleIntelFeed', IPC_CHANNELS.INTEL_TOGGLE_FEED, [{ id: 'feed-1', enabled: false }]],
      ['deleteIntelFeed', IPC_CHANNELS.INTEL_DELETE_FEED, [{ id: 'feed-custom-1' }]],
      ['refreshIntelFeeds', IPC_CHANNELS.INTEL_REFRESH_FEEDS, [{ feedIds: ['feed-1'] }]],
      [
        'listIntelItems',
        IPC_CHANNELS.INTEL_LIST_ITEMS,
        [{ region: 'global', matchedOnly: true, limit: 20 }]
      ],
      ['listKolPortfolios', IPC_CHANNELS.KOL_LIST_PORTFOLIOS, []],
      [
        'importCustomKol',
        IPC_CHANNELS.KOL_IMPORT_CUSTOM,
        [{ name: '价值红利', rawText: '600519 贵州茅台 50%\n00700 腾讯控股 50%' }]
      ],
      ['deleteKolPortfolio', IPC_CHANNELS.KOL_DELETE_PORTFOLIO, [{ id: 'kol-1' }]],
      ['refreshSec13f', IPC_CHANNELS.KOL_REFRESH_13F, [{ ciks: ['0001067983'] }]],
      [
        'simulateKolPortfolio',
        IPC_CHANNELS.KOL_SIMULATE,
        [{ kolPortfolioId: 'kol-1', budgetBaseMinor: 10_000_000 }]
      ],
      [
        'getShareCardPayload',
        IPC_CHANNELS.SHARE_GET_CARD_PAYLOAD,
        [{ title: '年度复盘', scope: 'investment', rangeDays: 365 }]
      ],
      ['getOcrSettings', IPC_CHANNELS.OCR_GET_SETTINGS, []],
      [
        'updateOcrSettings',
        IPC_CHANNELS.OCR_UPDATE_SETTINGS,
        [{ engineMode: 'local_tesseract', tesseractLang: 'chi_sim+eng' }]
      ],
      [
        'pickAndParseOcrImage',
        IPC_CHANNELS.OCR_PICK_AND_PARSE_IMAGE,
        [{ engineMode: 'local_tesseract' }]
      ],
      ['getMcpStatus', IPC_CHANNELS.MCP_GET_STATUS, []],
      [
        'updateMcpSettings',
        IPC_CHANNELS.MCP_UPDATE_SETTINGS,
        [{ enabled: true, accessMode: 'privacy_ratio_only', httpEnabled: false }]
      ],
      ['rotateMcpToken', IPC_CHANNELS.MCP_ROTATE_TOKEN, []],
      [
        'exportEmergencyKit',
        IPC_CHANNELS.EMERGENCY_EXPORT_KIT,
        [{ passphrase: 'strong-passphrase', ownerDisplayName: 'Alex' }]
      ],
      [
        'verifyEmergencyKit',
        IPC_CHANNELS.EMERGENCY_VERIFY_KIT,
        [{ passphrase: 'strong-passphrase' }]
      ],
      // v0.6 Stress Testing, Asset Correlation & Cross-Device Encrypted Sync Mirror
      [
        'getStressAndCorrelation',
        IPC_CHANNELS.ANALYTICS_GET_STRESS_AND_CORRELATION,
        [{ scope: 'net_worth', scenarioId: 'cn_hk_selloff' }]
      ],
      ['getSyncMirrorStatus', IPC_CHANNELS.SYNC_GET_STATUS, []],
      [
        'updateSyncMirrorSettings',
        IPC_CHANNELS.SYNC_UPDATE_SETTINGS,
        [{ enabled: true, mode: 'folder', folderPath: 'G:\\Gildstep-Sync' }]
      ],
      ['pickSyncMirrorFolder', IPC_CHANNELS.SYNC_PICK_FOLDER, []],
      [
        'testSyncMirrorConnection',
        IPC_CHANNELS.SYNC_TEST_CONNECTION,
        [{ mode: 'folder', folderPath: 'G:\\Gildstep-Sync' }]
      ],
      [
        'pushSyncMirrorNow',
        IPC_CHANNELS.SYNC_PUSH_NOW,
        [{ forceOverwriteOnConflict: false }]
      ],
      [
        'pullSyncMirrorAndRestore',
        IPC_CHANNELS.SYNC_PULL_AND_RESTORE,
        [{ verifyOnly: true }]
      ],
      // v0.7 Reconciliation Lock, Waterfall/Health, Four-Buckets, Risk Exposure,
      //      Backup Sandbox Drill, GitHub Update Check & Local Agent Research Workbench
      ['listReconciliationLocks', IPC_CHANNELS.RECONCILIATION_LIST_LOCKS, [{ scope: 'net_worth' }]],
      [
        'setReconciliationLock',
        IPC_CHANNELS.RECONCILIATION_SET_LOCK,
        [
          {
            scope: 'net_worth',
            lockedThroughDate: '2026-11-30',
            expectedNetWorthBaseMinor: 10_000_000,
            observedNetWorthBaseMinor: 10_000_000
          }
        ]
      ],
      ['deleteReconciliationLock', IPC_CHANNELS.RECONCILIATION_DELETE_LOCK, [{ id: 'lock-1' }]],
      [
        'getReconciliationStatus',
        IPC_CHANNELS.RECONCILIATION_GET_STATUS,
        [{ scope: 'net_worth', asOfDate: '2026-12-12' }]
      ],
      [
        'getWaterfallAndHealth',
        IPC_CHANNELS.ANALYTICS_GET_WATERFALL_AND_HEALTH,
        [{ scope: 'net_worth', fromDate: '2026-11-30', toDate: '2026-12-12' }]
      ],
      ['getFourBuckets', IPC_CHANNELS.ANALYTICS_GET_FOUR_BUCKETS, [{ scope: 'net_worth' }]],
      ['getRiskExposure', IPC_CHANNELS.ANALYTICS_GET_RISK_EXPOSURE, [{ scope: 'net_worth' }]],
      [
        'runBackupSandboxDrill',
        IPC_CHANNELS.BACKUP_RUN_SANDBOX_DRILL,
        [{ sourceKind: 'auto_snapshot' }]
      ],
      ['getLastBackupDrill', IPC_CHANNELS.BACKUP_GET_LAST_DRILL, []],
      ['pickEncryptedBackupFile', IPC_CHANNELS.BACKUP_PICK_ENCRYPTED_FILE, []],
      ['checkGithubUpdate', IPC_CHANNELS.APP_CHECK_GITHUB_UPDATE, [{ force: true }]],
      [
        'openGithubReleaseUrl',
        IPC_CHANNELS.APP_OPEN_RELEASE_URL,
        [{ url: 'https://github.com/suirinx/gildstep/releases/tag/v0.7.0' }]
      ],
      ['getAgentConfig', IPC_CHANNELS.AGENT_GET_CONFIG, []],
      ['updateAgentConfig', IPC_CHANNELS.AGENT_UPDATE_CONFIG, [{ includeAmounts: true }]],
      ['pickCustomAgentCli', IPC_CHANNELS.AGENT_PICK_CUSTOM_CLI, []],
      ['clearCustomAgentCli', IPC_CHANNELS.AGENT_CLEAR_CUSTOM_CLI, []],
      ['detectAgentProviders', IPC_CHANNELS.AGENT_DETECT_PROVIDERS, []],
      [
        'buildAgentContextPack',
        IPC_CHANNELS.AGENT_BUILD_CONTEXT_PACK,
        [{ strategyLens: 'rebalance_value', includeAmounts: true }]
      ],
      [
        'runLocalAgentAnalysis',
        IPC_CHANNELS.AGENT_RUN_LOCAL_ANALYSIS,
        [{ provider: 'agy', strategyLens: 'rebalance_value' }]
      ],
      ['cancelLocalAgentRun', IPC_CHANNELS.AGENT_CANCEL_RUN, [{ runId: 'run-1' }]],
      [
        'importManualAgentResult',
        IPC_CHANNELS.AGENT_IMPORT_MANUAL_RESULT,
        [{ rawText: '{}', strategyLens: 'rebalance_value' }]
      ],
      ['listResearchReports', IPC_CHANNELS.AGENT_LIST_REPORTS, [{ limit: 20 }]],
      ['getResearchReport', IPC_CHANNELS.AGENT_GET_REPORT, [{ id: 'rep-1' }]],
      ['deleteResearchReport', IPC_CHANNELS.AGENT_DELETE_REPORT, [{ id: 'rep-1' }]],
      ['listDecisionSignals', IPC_CHANNELS.AGENT_LIST_SIGNALS, [{ status: 'active' }]],
      [
        'updateDecisionSignalStatus',
        IPC_CHANNELS.AGENT_UPDATE_SIGNAL_STATUS,
        [{ id: 'sig-1', status: 'closed' }]
      ],
      [
        'evaluateDecisionSignalOutcomes',
        IPC_CHANNELS.AGENT_EVALUATE_OUTCOMES,
        [{ asOfDate: '2026-12-12' }]
      ],
      ['getDecisionSignalStats', IPC_CHANNELS.AGENT_GET_SIGNAL_STATS, [{}]],
      ['getWatchlistNextActions', IPC_CHANNELS.WATCHLIST_GET_NEXT_ACTIONS, []],
      // v0.10 Global Index Pulse, Dossier & System Doctor
      ['getBenchmarkPulse', IPC_CHANNELS.BENCHMARKS_PULSE, []],
      ['getInstrumentDossier', IPC_CHANNELS.DOSSIER_GET, [{ symbol: 'AAPL', market: 'US' }]],
      ['getDataCapabilityOverview', IPC_CHANNELS.DIAGNOSTICS_CAPABILITY, []],
      ['runSystemDoctor', IPC_CHANNELS.DIAGNOSTICS_RUN_DOCTOR, [{ includeNetworkProbes: false }]],
      // v0.11 Independent Market OHLCV Cache, Technical Indicators, Macro Regime & Research Memory
      ['getMarketCacheStatus', IPC_CHANNELS.MARKET_CACHE_STATUS, []],
      ['syncSymbolOhlcv', IPC_CHANNELS.MARKET_CACHE_SYNC_SYMBOL, [{ symbol: 'AAPL', market: 'US', rangeDays: 180 }]],
      ['getOhlcvIndicators', IPC_CHANNELS.MARKET_CACHE_GET_INDICATORS, [{ symbol: 'AAPL', market: 'US', limitBars: 180 }]],
      ['rebuildMarketCache', IPC_CHANNELS.MARKET_CACHE_REBUILD, []],
      ['getMarketRegimeSnapshot', IPC_CHANNELS.MARKET_REGIME_GET, []],
      ['listResearchMemory', IPC_CHANNELS.RESEARCH_MEMORY_LIST, [{ symbol: 'AAPL', market: 'US', limit: 20 }]],
      // v0.12 Pre-Trade Impact Simulator, Zero-LLM Quant Trio, Trading Behavior Analytics & Batch OHLCV Sync
      ['simulatePreTradeImpact', IPC_CHANNELS.PRETRADE_SIMULATE, [{ symbol: 'AAPL', market: 'US', action: 'buy', plannedAmountMinor: 100000 }]],
      ['screenQuantUniverse', IPC_CHANNELS.QUANT_SCREEN_UNIVERSE, [{ strategyId: 'quality_value' }]],
      ['computeEtfRotation', IPC_CHANNELS.QUANT_ETF_ROTATION, [{ topN: 2 }]],
      ['runQuantBacktest', IPC_CHANNELS.QUANT_RUN_BACKTEST, [{ strategyId: 'ma_trend_filter', symbol: '510300', market: 'CN_ETF' }]],
      ['getTradingBehaviorReview', IPC_CHANNELS.BEHAVIOR_GET_REVIEW, [{ scope: 'investment' }]],
      ['syncBatchOhlcv', IPC_CHANNELS.MARKET_CACHE_SYNC_BATCH, [{ includeHoldings: true }]],
      // v0.13 CYQ Chip Distribution, Short-Term Sentiment/Ladder/LHB & Isolated Paper/Loopback Auto-Execution
      ['getChipDistribution', IPC_CHANNELS.SHORTTERM_GET_CHIP, [{ symbol: '600519', market: 'CN_A' }]],
      ['refreshShortTermSentiment', IPC_CHANNELS.SHORTTERM_REFRESH_SENTIMENT, [{}]],
      ['getShortTermSentiment', IPC_CHANNELS.SHORTTERM_GET_SENTIMENT, []],
      ['getAutoExecutionState', IPC_CHANNELS.EXECUTION_GET_STATE, []],
      ['updateExecutionConfig', IPC_CHANNELS.EXECUTION_UPDATE_CONFIG, [{ liveBridgeEnabled: false }]],
      ['toggleExecutionKillSwitch', IPC_CHANNELS.EXECUTION_TOGGLE_KILL_SWITCH, [{ active: true }]],
      ['upsertAutoOrderRule', IPC_CHANNELS.EXECUTION_UPSERT_RULE, [{ symbol: '600519', market: 'CN_A', name: 'Moutai', side: 'buy', ruleKind: 'manual_conditional', quantityShares: 100, maxAmountMinor: 200000, executionMode: 'paper' }]],
      ['deleteAutoOrderRule', IPC_CHANNELS.EXECUTION_DELETE_RULE, [{ id: 'rule-1' }]],
      ['evaluateAutoOrderRules', IPC_CHANNELS.EXECUTION_EVALUATE_RULES, [{}]],
      ['placeExecutionOrder', IPC_CHANNELS.EXECUTION_PLACE_ORDER, [{ symbol: '600519', market: 'CN_A', name: 'Moutai', side: 'buy', quantityShares: 100, limitPriceScaled: 1500000000, executionMode: 'paper' }]],
      ['confirmExecutionOrder', IPC_CHANNELS.EXECUTION_CONFIRM_ORDER, [{ orderId: 'ord-1', approve: true }]],
      ['cancelExecutionOrder', IPC_CHANNELS.EXECUTION_CANCEL_ORDER, [{ orderId: 'ord-1' }]],
      ['resetPaperAccount', IPC_CHANNELS.EXECUTION_RESET_PAPER, [{}]],
      // v1.0.0 Fundamentals, Macro Risk Factors, Locked-Symbol Follow-Up Q&A, Native Claude CLI Bind & OCR Watchlist Batch
      ['getFundamentalsSnapshot', IPC_CHANNELS.FUNDAMENTALS_GET, [{ symbol: '600519', market: 'CN_A' }]],
      ['getMacroRiskIndicators', IPC_CHANNELS.MACRO_RISK_GET, [{}]],
      ['askSymbolFollowUp', IPC_CHANNELS.AGENT_ASK_SYMBOL_FOLLOWUP, [{ symbol: '600519', market: 'CN_A', question: 'Valuation check?' }]],
      ['bindClaudeCli', IPC_CHANNELS.AGENT_BIND_CLAUDE_CLI, []],
      ['importOcrWatchlistText', IPC_CHANNELS.OCR_IMPORT_WATCHLIST_TEXT, [{ rawText: '600519 NVDA', commit: false }]],
      // v1.0.1 Built-in SHA-256 Auto-Updater & Unified 3-CLI Bind (claude / codex / agy)
      ['getAppUpdateState', IPC_CHANNELS.APP_UPDATE_GET_STATE, []],
      ['setAppUpdateSettings', IPC_CHANNELS.APP_UPDATE_SET_SETTINGS, [{ autoCheckOnStartup: true, autoDownloadUpdates: false }]],
      ['downloadAppUpdate', IPC_CHANNELS.APP_UPDATE_DOWNLOAD, [{ force: false }]],
      ['installAppUpdate', IPC_CHANNELS.APP_UPDATE_INSTALL, [{ silent: true }]],
      ['bindProviderCli', IPC_CHANNELS.AGENT_BIND_PROVIDER_CLI, [{ provider: 'claude', verifyProtocol: true }]],
      // v1.1.0 Trusted Market Data Quality, Capital Flow & Bilingual Name-to-Code Resolution
      ['getCapitalFlowSnapshot', IPC_CHANNELS.CAPITAL_FLOW_GET, [{ symbol: '600519', market: 'CN_A' }]],
      ['resolveInstrumentQuery', IPC_CHANNELS.INSTRUMENTS_RESOLVE_QUERY, [{ query: '茅台', limit: 10 }]],
      ['getInstrumentDataQuality', IPC_CHANNELS.MARKET_DATA_QUALITY_GET, [{ symbol: '600519', market: 'CN_A' }]],
      // v1.2.0 Full-Control MCP Approval/Audit, Persistent Research Sessions & Declarative Strategies
      ['listMcpPendingApprovals', IPC_CHANNELS.MCP_LIST_PENDING_APPROVALS, []],
      ['resolveMcpApproval', IPC_CHANNELS.MCP_RESOLVE_APPROVAL, [{ approvalId: 'appr-1', approved: true }]],
      ['listMcpActionAudit', IPC_CHANNELS.MCP_LIST_ACTION_AUDIT, [{ limit: 50 }]],
      ['listResearchSessions', IPC_CHANNELS.RESEARCH_SESSIONS_LIST, [{ symbol: '600519', market: 'CN_A' }]],
      ['getResearchSession', IPC_CHANNELS.RESEARCH_SESSIONS_GET, [{ sessionId: 'sess-1' }]],
      ['deleteResearchSession', IPC_CHANNELS.RESEARCH_SESSIONS_DELETE, [{ sessionId: 'sess-1' }]],
      ['evaluateInstrumentStrategies', IPC_CHANNELS.STRATEGIES_EVALUATE_INSTRUMENT, [{ symbol: '600519', market: 'CN_A' }]],
      ['getStrategyCalibrationAndReassess', IPC_CHANNELS.STRATEGIES_GET_CALIBRATION_AND_REASSESS, []],
      // v1.3.0 Sector Board Rankings & Market Breadth, 5-Tier Controlled Screening Funnel
      ['getMarketBreadthAndSectors', IPC_CHANNELS.MARKET_BREADTH_SECTORS_GET, [{ forceRefresh: false }]],
      ['runScreeningFunnel', IPC_CHANNELS.QUANT_RUN_SCREENING_FUNNEL, [{ tiers: ['L1_holdings', 'L4_cn_us_sectors'], usSector: 'tech_semi' }]],
      // v1.4.0 Compliant Multi-Broker Read-Only Sync & Reconciliation (IBKR / Charles Schwab / Firstrade)
      ['getBrokerSyncStatus', IPC_CHANNELS.BROKER_SYNC_GET_STATUS, []],
      ['updateBrokerSyncConfig', IPC_CHANNELS.BROKER_SYNC_UPDATE_CONFIG, [{ provider: 'ibkr', ibkrQueryId: '123456' }]],
      ['pickBrokerDropFolder', IPC_CHANNELS.BROKER_SYNC_PICK_DROP_FOLDER, []],
      ['fetchBrokerSyncPreview', IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW, [{ provider: 'ibkr', targetAccountId: 'acc-1', rawContent: '<FlexQueryResponse/>' }]],
      ['commitBrokerSyncPreview', IPC_CHANNELS.BROKER_SYNC_COMMIT_PREVIEW, [{ previewToken: 'tok-broker-1', selectedTxIndices: [0], applyCashCalibration: false }]],
      ['buildSchwabAuthUrl', IPC_CHANNELS.BROKER_SYNC_BUILD_SCHWAB_AUTH_URL, [{ redirectUri: 'https://127.0.0.1:8182/callback' }]],
      // v1.5.0 Agent Trajectory Eval, Funnel Prewarm, Custom Declarative Strategies, Symbol Catalysts & Broker Listener/Watcher
      ['runAgentTrajectoryEval', IPC_CHANNELS.AGENT_RUN_TRAJECTORY_EVAL, [{}]],
      ['prewarmFunnelUniverse', IPC_CHANNELS.QUANT_PREWARM_FUNNEL_UNIVERSE, [{ limit: 5 }]],
      ['listCustomStrategies', IPC_CHANNELS.QUANT_LIST_CUSTOM_STRATEGIES, []],
      ['importCustomStrategies', IPC_CHANNELS.QUANT_IMPORT_CUSTOM_STRATEGIES, [{ rawText: '{}' }]],
      ['deleteCustomStrategy', IPC_CHANNELS.QUANT_DELETE_CUSTOM_STRATEGY, [{ strategyId: 'custom_test' }]],
      ['exportCustomStrategies', IPC_CHANNELS.QUANT_EXPORT_CUSTOM_STRATEGIES, [{ format: 'yaml' }]],
      ['getSymbolCatalysts', IPC_CHANNELS.INTEL_GET_SYMBOL_CATALYSTS, [{ symbol: 'AAPL', market: 'US' }]],
      ['startSchwabListener', IPC_CHANNELS.BROKER_SYNC_START_SCHWAB_LISTENER, [{ redirectUri: 'http://127.0.0.1:0/callback' }]],
      ['stopSchwabListener', IPC_CHANNELS.BROKER_SYNC_STOP_SCHWAB_LISTENER, []],
      ['setFirstradeWatcher', IPC_CHANNELS.BROKER_SYNC_SET_FIRSTRADE_WATCHER, [{ enabled: false }]],
      ['getBrokerWatcherStatus', IPC_CHANNELS.BROKER_SYNC_GET_WATCHER_STATUS, []],
      // v1.6.0 Annual Portfolio Attribution, Realized Tax P&L, US 30-Day Wash Sale & Rebalance Execution Progress
      [
        'getAnnualAttribution',
        IPC_CHANNELS.ANALYTICS_GET_ANNUAL_ATTRIBUTION,
        [{ period: 'trailing_12m', usDividendWithholdingRateBps: 1000, rebalanceLookbackDays: 30 }]
      ],
      // v1.7.0 Custom Strategy Backtesting & Cross-Asset Macro Context
      [
        'runCustomStrategyBacktest',
        IPC_CHANNELS.QUANT_RUN_CUSTOM_STRATEGY_BACKTEST,
        [{ strategyId: 'ma_golden_cross', symbol: '600519', market: 'CN_A' }]
      ],
      [
        'getCrossAssetContext',
        IPC_CHANNELS.INTEL_GET_CROSS_ASSET_CONTEXT,
        [{ market: 'US', sector: 'tech', includeNewsflash: true }]
      ],
      // v1.8.1 Global Market Trends & Corporate Action Stock Split
      [
        'getGlobalMarketTrends',
        IPC_CHANNELS.MARKET_GET_GLOBAL_TRENDS,
        [{ range: '3M' }]
      ],
      [
        'applyStockSplit',
        IPC_CHANNELS.PORTFOLIO_APPLY_STOCK_SPLIT,
        [{ assetId: 'asset-1', eventDate: '2026-12-10', ratioNumerator: 4, ratioDenominator: 1 }]
      ],
      // v1.9.0 Wealth Management Closure & Persistent AI Copilot Threads
      ['listLedgerActivities', IPC_CHANNELS.WEALTH_LIST_ACTIVITIES, [{ search: 'AAPL' }]],
      [
        'batchTagActivities',
        IPC_CHANNELS.WEALTH_BATCH_TAG_ACTIVITIES,
        [{ eventIds: ['e1'], tags: ['core'], mode: 'add' }]
      ],
      [
        'reverseLedgerActivity',
        IPC_CHANNELS.WEALTH_REVERSE_ACTIVITY,
        [{ eventId: 'e1', reason: 'undo' }]
      ],
      [
        'editLedgerActivity',
        IPC_CHANNELS.WEALTH_EDIT_LEDGER_ACTIVITY,
        [{ eventId: 'e1', amountMinor: 100_00, note: 'edited' }]
      ],
      [
        'getReturnCalendar',
        IPC_CHANNELS.WEALTH_GET_RETURN_CALENDAR,
        [{ year: 2026, month: 12, scope: 'net_worth' }]
      ],
      ['listWealthGoals', IPC_CHANNELS.WEALTH_LIST_GOALS, [{ includeArchived: false }]],
      [
        'upsertWealthGoal',
        IPC_CHANNELS.WEALTH_UPSERT_GOAL,
        [
          {
            name: 'FIRE',
            category: 'fire',
            targetAmountMinor: 500_000_00,
            currency: 'CNY',
            targetDate: '2035-12-31'
          }
        ]
      ],
      ['deleteWealthGoal', IPC_CHANNELS.WEALTH_DELETE_GOAL, [{ id: 'g1' }]],
      ['listContributionLimits', IPC_CHANNELS.WEALTH_LIST_CONTRIBUTION_LIMITS, [{ taxYear: 2026 }]],
      [
        'upsertContributionLimit',
        IPC_CHANNELS.WEALTH_UPSERT_CONTRIBUTION_LIMIT,
        [
          {
            name: 'CN Pension',
            taxYear: 2026,
            category: 'cn_pension',
            annualLimitMinor: 12000_00,
            currency: 'CNY'
          }
        ]
      ],
      ['deleteContributionLimit', IPC_CHANNELS.WEALTH_DELETE_CONTRIBUTION_LIMIT, [{ id: 'l1' }]],
      ['listSipPlans', IPC_CHANNELS.WEALTH_LIST_SIP_PLANS, [{ activeOnly: true }]],
      [
        'upsertSipPlan',
        IPC_CHANNELS.WEALTH_UPSERT_SIP_PLAN,
        [
          {
            assetId: 'ast1',
            accountId: 'acc1',
            amountMinor: 3000_00,
            currency: 'CNY',
            frequency: 'monthly',
            dayOfPeriod: 15
          }
        ]
      ],
      ['deleteSipPlan', IPC_CHANNELS.WEALTH_DELETE_SIP_PLAN, [{ id: 's1' }]],
      ['executeSipPlanNow', IPC_CHANNELS.WEALTH_EXECUTE_SIP_PLAN_NOW, [{ planId: 's1' }]],
      ['listDividendTaxRules', IPC_CHANNELS.WEALTH_LIST_DIVIDEND_TAX_RULES, []],
      [
        'upsertDividendTaxRule',
        IPC_CHANNELS.WEALTH_UPSERT_DIVIDEND_TAX_RULE,
        [{ scopeKind: 'market', scopeKey: 'US', withholdingBps: 1000 }]
      ],
      ['deleteDividendTaxRule', IPC_CHANNELS.WEALTH_DELETE_DIVIDEND_TAX_RULE, [{ id: 'tr1' }]],
      [
        'getAfterTaxIncomeForecast',
        IPC_CHANNELS.WEALTH_GET_AFTER_TAX_INCOME_FORECAST,
        [{ asOfDate: '2026-12-11' }]
      ],
      ['getPortfolioXray', IPC_CHANNELS.WEALTH_GET_PORTFOLIO_XRAY, [{ scope: 'investment' }]],
      [
        'getWealthCorrelationMatrix',
        IPC_CHANNELS.WEALTH_GET_CORRELATION_MATRIX,
        [{ scope: 'investment' }]
      ],
      ['getFeesDragSummary', IPC_CHANNELS.WEALTH_GET_FEES_DRAG_SUMMARY, [{ scope: 'investment' }]],
      ['listCopilotThreads', IPC_CHANNELS.COPILOT_LIST_THREADS, [{ limit: 20 }]],
      [
        'createCopilotThread',
        IPC_CHANNELS.COPILOT_CREATE_THREAD,
        [{ title: 'Review', contextScope: 'overview' }]
      ],
      ['getCopilotMessages', IPC_CHANNELS.COPILOT_GET_MESSAGES, [{ threadId: 't1' }]],
      [
        'appendCopilotMessage',
        IPC_CHANNELS.COPILOT_APPEND_MESSAGE,
        [{ threadId: 't1', role: 'user', content: 'Hello' }]
      ],
      ['deleteCopilotThread', IPC_CHANNELS.COPILOT_DELETE_THREAD, [{ threadId: 't1' }]],
      // v1.9.0 Local AI Agent Evolution
      [
        'parseNaturalLanguageActions',
        IPC_CHANNELS.AGENT_PARSE_NL_ACTIONS,
        [{ rawText: 'Buy 20 AAPL at 240 USD yesterday' }]
      ],
      [
        'executeApprovedDraftActions',
        IPC_CHANNELS.AGENT_EXECUTE_NL_DRAFTS,
        [{ drafts: [] }]
      ],
      [
        'listLocalOllamaModels',
        IPC_CHANNELS.AGENT_LIST_OLLAMA_MODELS,
        [{ baseUrl: 'http://127.0.0.1:11434' }]
      ],
      [
        'getSymbolThesisDrift',
        IPC_CHANNELS.AGENT_GET_SYMBOL_THESIS_DRIFT,
        [{ symbol: 'AAPL', market: 'US' }]
      ],
      ['getRedactedWebhookConfig', IPC_CHANNELS.WEBHOOK_GET_CONFIG, []],
      [
        'updateRedactedWebhookConfig',
        IPC_CHANNELS.WEBHOOK_UPDATE_CONFIG,
        [{ enabled: false, autoPostMarketReview: false }]
      ],
      ['testRedactedWebhook', IPC_CHANNELS.WEBHOOK_TEST, []],
      [
        'sendRedactedBriefWebhook',
        IPC_CHANNELS.WEBHOOK_SEND_BRIEF,
        [{ title: 'Daily Brief', conclusion: 'Neutral regime.' }]
      ],
      // v1.9.1 Dual-Broker Live API & Plan A Mandatory 2-Step Trade Approval Gate
      ['getBrokerLiveConfig', IPC_CHANNELS.BROKER_LIVE_GET_CONFIG, []],
      [
        'updateIbkrGatewayConfig',
        IPC_CHANNELS.BROKER_LIVE_UPDATE_IBKR_GATEWAY,
        [{ enabled: true, baseUrl: 'https://127.0.0.1:5000', allowSelfSignedLoopbackTls: true }]
      ],
      [
        'testIbkrGatewayConnection',
        IPC_CHANNELS.BROKER_LIVE_TEST_IBKR_GATEWAY,
        [{ baseUrl: 'https://127.0.0.1:5000' }]
      ],
      ['tickleIbkrGateway', IPC_CHANNELS.BROKER_LIVE_TICKLE_IBKR_GATEWAY, []],
      [
        'getBrokerLiveSnapshot',
        IPC_CHANNELS.BROKER_LIVE_GET_SNAPSHOT,
        [{ includeLocalLedgerDiff: true }]
      ],
      [
        'getBrokerLiveQuotes',
        IPC_CHANNELS.BROKER_LIVE_GET_QUOTES,
        [{ provider: 'schwab', symbols: ['AAPL'] }]
      ],
      [
        'getBrokerOptionChain',
        IPC_CHANNELS.BROKER_LIVE_GET_OPTION_CHAIN,
        [{ provider: 'schwab', symbol: 'AAPL' }]
      ],
      [
        'previewBrokerOrderWhatIf',
        IPC_CHANNELS.BROKER_LIVE_PREVIEW_WHATIF,
        [{ provider: 'ibkr', accountId: 'U12345', action: 'BUY', symbol: 'AAPL', quantity: 10, orderType: 'LMT', limitPrice: 215, tif: 'DAY' }]
      ],
      [
        'requestLiveTradeApproval',
        IPC_CHANNELS.BROKER_LIVE_REQUEST_TRADE_APPROVAL,
        [{ intent: { provider: 'ibkr', accountId: 'U12345', action: 'BUY', symbol: 'AAPL', quantity: 10, orderType: 'LMT', limitPrice: 215, tif: 'DAY' }, source: 'ui' }]
      ],
      [
        'resolveLiveTradeApproval',
        IPC_CHANNELS.BROKER_LIVE_RESOLVE_TRADE_APPROVAL,
        [{ approvalId: 'appr-1', nonce: 'n1', decision: 'approve', humanConfirmedCheckbox: true }]
      ],
      ['listPendingTradeApprovals', IPC_CHANNELS.BROKER_LIVE_LIST_PENDING_APPROVALS, []],
      ['listPendingIbkrReplies', IPC_CHANNELS.BROKER_LIVE_LIST_PENDING_REPLIES, []],
      [
        'resolveIbkrOrderReply',
        IPC_CHANNELS.BROKER_LIVE_RESOLVE_IBKR_REPLY,
        [{ approvalId: 'appr-1', replyId: 'reply-1', nonce: 'n1', decision: 'confirm', humanConfirmedCheckbox: true }]
      ],
      ['getBrokerReadableScopes', IPC_CHANNELS.BROKER_LIVE_GET_READABLE_SCOPES, []],
      [
        'updateBrokerReadableScopes',
        IPC_CHANNELS.BROKER_LIVE_UPDATE_READABLE_SCOPES,
        [{ preset: 'default' }]
      ],
      [
        'fetchBrokerReadableFeed',
        IPC_CHANNELS.BROKER_LIVE_FETCH_READABLE_FEED,
        [{ provider: 'schwab', moverIndex: '$SPX' }]
      ],
      ['listBrokerLiveAudit', IPC_CHANNELS.BROKER_LIVE_LIST_AUDIT, [{ limit: 20 }]],
      // v1.9.2 Mobile Companion Sync (.gsproj / .gsdraft / Zero-Secret QR) & SQLite Maintenance
      ['publishMobileProjectionNow', IPC_CHANNELS.SYNC_PUBLISH_MOBILE_PROJECTION, [{}]],
      ['getMobilePairingPayload', IPC_CHANNELS.SYNC_GET_MOBILE_PAIRING_PAYLOAD, []],
      ['scanMobileDraftInbox', IPC_CHANNELS.SYNC_SCAN_MOBILE_DRAFT_INBOX, [{}]],
      [
        'commitMobileDraftInboxItems',
        IPC_CHANNELS.SYNC_COMMIT_MOBILE_DRAFT_INBOX,
        [{ draftIds: ['11111111-1111-4111-8111-111111111111'] }]
      ],
      [
        'dismissMobileDraftInboxItem',
        IPC_CHANNELS.SYNC_DISMISS_MOBILE_DRAFT_INBOX,
        [{ draftId: '11111111-1111-4111-8111-111111111111' }]
      ],
      ['runSqliteMaintenance', IPC_CHANNELS.BACKUP_RUN_SQLITE_MAINTENANCE, []],
      // v1.9.5 LAN Wi-Fi Sync, Transfer Review, Portable ZIP Export, Custom CSV Mappings, Health Center & Time Machine
      ['startLanSync', IPC_CHANNELS.SYNC_LAN_START, [{ port: 19455 }]],
      ['stopLanSync', IPC_CHANNELS.SYNC_LAN_STOP, []],
      ['getLanSyncStatus', IPC_CHANNELS.SYNC_LAN_GET_STATUS, []],
      ['scanUnmatchedTransfers', IPC_CHANNELS.WEALTH_SCAN_UNMATCHED_TRANSFERS, [{ maxDayGap: 3 }]],
      [
        'linkTransferPairs',
        IPC_CHANNELS.WEALTH_LINK_TRANSFER_PAIRS,
        [{ pairs: [{ outflowEventId: 'ev-out-1', inflowEventId: 'ev-in-1' }] }]
      ],
      [
        'exportPortableDataBundle',
        IPC_CHANNELS.BACKUP_EXPORT_PORTABLE_DATA_BUNDLE,
        [{ outputPath: 'C:\\tmp\\portable.zip' }]
      ],
      ['listCustomCsvMappings', IPC_CHANNELS.IMPORT_LIST_CUSTOM_MAPPINGS, []],
      [
        'saveCustomCsvMapping',
        IPC_CHANNELS.IMPORT_SAVE_CUSTOM_MAPPING,
        [{ name: 'My Broker CSV', mapping: { date: 'Date', amount: 'Amount' }, defaultCurrency: 'USD' }]
      ],
      ['deleteCustomCsvMapping', IPC_CHANNELS.IMPORT_DELETE_CUSTOM_MAPPING, [{ id: 'map-1' }]],
      ['getHealthCenter', IPC_CHANNELS.DIAGNOSTICS_GET_HEALTH_CENTER, []],
      [
        'dismissHealthIssue',
        IPC_CHANNELS.DIAGNOSTICS_DISMISS_HEALTH_ISSUE,
        [{ issueId: 'prices:missing:ast-1' }]
      ],
      [
        'restoreHealthIssue',
        IPC_CHANNELS.DIAGNOSTICS_RESTORE_HEALTH_ISSUE,
        [{ issueId: 'prices:missing:ast-1' }]
      ],
      [
        'getHoldingsAsOfDate',
        IPC_CHANNELS.PORTFOLIO_GET_HOLDINGS_AS_OF_DATE,
        [{ asOfDate: '2026-12-01', scope: 'net_worth' }]
      ],
      // Round 7: Safe Maintenance Repo Operations
      [
        'editHoldingPosition',
        IPC_CHANNELS.PORTFOLIO_EDIT_HOLDING,
        [{ assetId: 'ast-1', targetSharesScaled: 100000000 }]
      ],
      [
        'deleteHoldingPosition',
        IPC_CHANNELS.PORTFOLIO_DELETE_HOLDING,
        [{ assetId: 'ast-1', mode: 'close_out' }]
      ],
      [
        'clearAllLedgerHistory',
        IPC_CHANNELS.PORTFOLIO_CLEAR_ALL_HISTORY,
        [{ keepAccounts: true }]
      ],
      [
        'deleteAccountHard',
        IPC_CHANNELS.PORTFOLIO_DELETE_ACCOUNT_HARD,
        [{ accountId: 'acc-1', mode: 'archive' }]
      ],
      [
        'setManualPriceBySymbol',
        IPC_CHANNELS.QUOTES_SET_MANUAL_PRICE,
        [{ symbol: 'NVDA', priceScaled: 145000000, currency: 'USD' }]
      ],
      // Round 7: EXE Agent Onboarding + 9 Feature Toggles & Opt-In Handlers
      ['getAgentFeatureConfig', IPC_CHANNELS.AGENT_GET_FEATURE_CONFIG, []],
      [
        'setAgentFeatureConfig',
        IPC_CHANNELS.AGENT_SET_FEATURE_CONFIG,
        [{ enhancementsEnabled: true }]
      ],
      ['markAgentOnboardingPrompted', IPC_CHANNELS.AGENT_MARK_ONBOARDING_PROMPTED, []],
      [
        'summarizeFlashNews48h',
        IPC_CHANNELS.AGENT_SUMMARIZE_FLASH_NEWS_48H,
        [{ items: [{ title: 'Fed holds rates' }] }]
      ],
      [
        'analyzeDisclosureWithAgent',
        IPC_CHANNELS.AGENT_ANALYZE_DISCLOSURE,
        [{ filingKind: 'form4', entityName: 'NVIDIA', publicExcerptText: 'Filed Form 4' }]
      ],
      [
        'generateTop50EarningsBrief',
        IPC_CHANNELS.AGENT_GENERATE_TOP50_EARNINGS_BRIEF,
        [{ entries: [{ symbol: 'AAPL', name: 'Apple', nextEarningsDate: '2027-01-29', dateStatus: 'confirmed' }] }]
      ],
      [
        'parseComplexBookkeepingFallback',
        IPC_CHANNELS.AGENT_PARSE_COMPLEX_BOOKKEEPING,
        [{ rawText: 'Buy 10 NVDA @140 USD' }]
      ],
      [
        'coachRebalancePlan',
        IPC_CHANNELS.AGENT_COACH_REBALANCE_PLAN,
        [{ allocations: [{ bucketKey: 'us', label: 'US', currentWeightBps: 6000, targetWeightBps: 5000, driftBps: 1000 }] }]
      ],
      [
        'generateCustomStrategyDsl',
        IPC_CHANNELS.AGENT_GENERATE_CUSTOM_STRATEGY_DSL,
        [{ prompt: 'RSI oversold mean reversion' }]
      ],
      [
        'diagnoseDataHealth',
        IPC_CHANNELS.AGENT_DIAGNOSE_DATA_HEALTH,
        [{ issues: [{ code: 'MISSING_PRICE', symbol: 'NVDA', severity: 'error' }] }]
      ],
      // Unified Bi-Directional Agent Runtime, Undo Journal, Contradiction Audit, Telemetry & UI Control Bus
      ['getAgentTakeoverState', IPC_CHANNELS.AGENT_RUNTIME_GET_TAKEOVER_STATE, []],
      [
        'setAgentAutonomyMode',
        IPC_CHANNELS.AGENT_RUNTIME_SET_AUTONOMY_MODE,
        [{ autonomyMode: 'full_delegation_with_undo' }]
      ],
      ['pauseAgentTakeover', IPC_CHANNELS.AGENT_RUNTIME_PAUSE_TAKEOVER, []],
      ['resumeAgentTakeover', IPC_CHANNELS.AGENT_RUNTIME_RESUME_TAKEOVER, []],
      ['listAgentUndoJournal', IPC_CHANNELS.AGENT_RUNTIME_LIST_UNDO_JOURNAL, [{ limit: 15 }]],
      ['undoAgentAction', IPC_CHANNELS.AGENT_RUNTIME_UNDO_ACTION, [{}]],
      [
        'auditLedgerContradictions',
        IPC_CHANNELS.AGENT_RUNTIME_AUDIT_LEDGER_CONTRADICTIONS,
        [{ asOfDate: '2026-12-15' }]
      ],
      [
        'getBeginnerPortfolioBrief',
        IPC_CHANNELS.AGENT_RUNTIME_GET_BEGINNER_BRIEF,
        [{ scope: 'investment' }]
      ],
      [
        'applySafeLedgerRepair',
        IPC_CHANNELS.AGENT_RUNTIME_APPLY_SAFE_REPAIR,
        [{ dryRun: true, operations: [] }]
      ],
      ['listRuntimeHealthEvents', IPC_CHANNELS.DIAGNOSTICS_LIST_RUNTIME_EVENTS, [{ limit: 20 }]],
      [
        'reportRendererError',
        IPC_CHANNELS.DIAGNOSTICS_REPORT_RENDERER_ERROR,
        [{ kind: 'renderer_error', code: 'REACT_BOUNDARY', activeView: 'dashboard' }]
      ],
      [
        'reportAgentUiState',
        IPC_CHANNELS.AGENT_UI_REPORT_STATE,
        [{ activeView: 'dashboard', activeModal: null }]
      ],
      // v1.4.0 Deep Analytics, Direct API Key, Weekly Patrol, NL Quick Entry, Demo Sandbox, Templates, Tags & Sync
      ['getTwrrBenchmarkOverlay', IPC_CHANNELS.ANALYTICS_GET_TWRR_BENCHMARK_OVERLAY, [{}]],
      ['getThreeFactorAttribution', IPC_CHANNELS.ANALYTICS_GET_THREE_FACTOR_ATTRIBUTION, [{}]],
      ['getDividendCalendarV14', IPC_CHANNELS.ANALYTICS_GET_DIVIDEND_CALENDAR_V14, [{}]],
      ['runWhatIfStress', IPC_CHANNELS.ANALYTICS_RUN_WHAT_IF_STRESS, [{}]],
      ['simulateLumpSumVsDca', IPC_CHANNELS.ANALYTICS_SIMULATE_LUMP_SUM_VS_DCA, [{}]],
      ['saveDirectApiKeyConfig', IPC_CHANNELS.AGENT_SAVE_DIRECT_API_KEY_CONFIG, [{}]],
      ['clearDirectApiKey', IPC_CHANNELS.AGENT_CLEAR_DIRECT_API_KEY, []],
      ['testDirectApiKeyConnection', IPC_CHANNELS.AGENT_TEST_DIRECT_API_KEY, []],
      ['getPatrolSchedule', IPC_CHANNELS.AGENT_GET_PATROL_SCHEDULE, []],
      ['updatePatrolSchedule', IPC_CHANNELS.AGENT_UPDATE_PATROL_SCHEDULE, [{}]],
      ['runWeeklyPatrolNow', IPC_CHANNELS.AGENT_RUN_WEEKLY_PATROL_NOW, [{}]],
      ['listWeeklyBriefs', IPC_CHANNELS.AGENT_LIST_WEEKLY_BRIEFS, []],
      ['parseNlQuickEntry', IPC_CHANNELS.AGENT_PARSE_NL_QUICK_ENTRY, [{ inputText: '买入 AAPL 10股' }]],
      ['confirmNlQuickEntryDraft', IPC_CHANNELS.AGENT_CONFIRM_NL_QUICK_ENTRY, [{}]],
      ['getDemoSandboxStatus', IPC_CHANNELS.DEMO_GET_STATUS, []],
      ['enterDemoSandbox', IPC_CHANNELS.DEMO_ENTER, [{}]],
      ['exitDemoSandbox', IPC_CHANNELS.DEMO_EXIT, []],
      ['resetDemoSandbox', IPC_CHANNELS.DEMO_RESET, [{}]],
      ['getImportSampleCsv', IPC_CHANNELS.IMPORT_GET_SAMPLE_CSV, [{ presetId: 'snowball_x' }]],
      ['listStrategyTags', IPC_CHANNELS.PORTFOLIO_LIST_STRATEGY_TAGS, [{}]],
      ['setAssetStrategyTags', IPC_CHANNELS.PORTFOLIO_SET_ASSET_STRATEGY_TAGS, [{ assetId: 'a1' }]],
      ['upsertCustomStrategyTag', IPC_CHANNELS.PORTFOLIO_UPSERT_CUSTOM_STRATEGY_TAG, [{}]],
      ['deleteCustomStrategyTag', IPC_CHANNELS.PORTFOLIO_DELETE_CUSTOM_STRATEGY_TAG, [{ tagId: 't1' }]],
      ['getS3SyncConfig', IPC_CHANNELS.SYNC_V1_GET_S3_CONFIG, []],
      ['saveS3SyncConfig', IPC_CHANNELS.SYNC_V1_SAVE_S3_CONFIG, [{}]],
      ['clearS3SyncConfig', IPC_CHANNELS.SYNC_V1_CLEAR_S3_CONFIG, []],
      ['testS3SyncConnection', IPC_CHANNELS.SYNC_V1_TEST_S3_CONNECTION, []],
      ['detectCloudSyncFolders', IPC_CHANNELS.SYNC_DETECT_CLOUD_FOLDERS, []],
      ['getSyncOverwritePolicy', IPC_CHANNELS.SYNC_V1_GET_OVERWRITE_POLICY, []],
      ['previewOverwriteSync', IPC_CHANNELS.SYNC_V1_PREVIEW_OVERWRITE_SYNC, [{}]],
      ['executeOverwriteSync', IPC_CHANNELS.SYNC_V1_EXECUTE_OVERWRITE_SYNC, [{}]],
      // Window & OS Shell
      ['minimizeWindow', IPC_CHANNELS.WINDOW_MINIMIZE, []],
      ['toggleMaximizeWindow', IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE, []],
      ['closeWindow', IPC_CHANNELS.WINDOW_CLOSE, []],
      ['isWindowMaximized', IPC_CHANNELS.WINDOW_IS_MAXIMIZED, []],
      ['openPathInExplorer', IPC_CHANNELS.WINDOW_OPEN_PATH, [{ target: 'backups' }]]
    ]

    // Ensure every single IPC_CHANNELS entry is covered by FolioApi!
    expect(methodChannelPairs.length).toBe(Object.keys(IPC_CHANNELS).length)

    for (const [methodName, expectedChannel, callArgs] of methodChannelPairs) {
      mockInvoke.mockClear()
      const fn = api[methodName] as (...args: unknown[]) => Promise<unknown>
      await fn(...callArgs)
      expect(mockInvoke).toHaveBeenCalledTimes(1)
      expect(mockInvoke.mock.calls[0][0]).toBe(expectedChannel)
      if (callArgs.length > 0) {
        expect(mockInvoke.mock.calls[0][1]).toEqual(callArgs[0])
      }
    }

    // Hardening: setClientContext attaches { expectedProfile, expectedGeneration } as 2nd IPC arg
    api.setClientContext?.({ expectedProfile: 'real', expectedGeneration: 4 })
    mockInvoke.mockClear()
    await api.upsertGroup({ name: 'CtxGroup', scope: 'investment', color: '#1d4ed8' })
    expect(mockInvoke).toHaveBeenCalledWith(
      IPC_CHANNELS.PORTFOLIO_UPSERT_GROUP,
      { name: 'CtxGroup', scope: 'investment', color: '#1d4ed8' },
      { expectedProfile: 'real', expectedGeneration: 4 }
    )
    mockInvoke.mockClear()
    await api.commitQuickCheckinBatch({
      asOfDate: '2026-12-11',
      expectedGeneration: 4,
      idempotencyKey: 'ck-ctx',
      cashUpdates: [],
      calibrationUpdates: [],
      cardUpdates: [],
      takeSnapshotAfter: false
    })
    expect(mockInvoke).toHaveBeenCalledWith(
      IPC_CHANNELS.CHECKIN_COMMIT_BATCH,
      {
        asOfDate: '2026-12-11',
        expectedGeneration: 4,
        idempotencyKey: 'ck-ctx',
        cashUpdates: [],
        calibrationUpdates: [],
        cardUpdates: [],
        takeSnapshotAfter: false
      },
      { expectedProfile: 'real', expectedGeneration: 4 }
    )
    api.setClientContext?.(null)
    mockInvoke.mockClear()
    await api.listGroups()
    expect(mockInvoke).toHaveBeenCalledWith(IPC_CHANNELS.PORTFOLIO_LIST_GROUPS)
  })

  it('keeps src/preload/index.ts strictly sandbox-safe with ZERO Node built-in imports or raw ipcRenderer exposure', () => {
    const preloadSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/preload/index.ts'),
      'utf-8'
    )
    // Forbidden Node built-in / native module imports
    expect(preloadSource).not.toMatch(/from\s+['"]node:/)
    expect(preloadSource).not.toMatch(
      /from\s+['"](fs|path|os|crypto|child_process|net|http|https|sqlite|better-sqlite3)['"]/
    )
    expect(preloadSource).not.toMatch(/require\s*\(/)
    // Never expose raw ipcRenderer to renderer world
    expect(preloadSource).not.toMatch(/exposeInMainWorld\s*\(\s*['"]ipcRenderer['"]/)
    const exposed = exposedApis.folioApi as Record<string, unknown>
    expect(exposed).toBeDefined()
    expect('ipcRenderer' in exposed).toBe(false)
    expect('send' in exposed).toBe(false)
    expect('invoke' in exposed).toBe(false)
  })

  it('wires all 12 IPC_EVENTS listeners, strips Electron event arg, and removes ONLY the exact listener on unsubscribe', () => {
    const api = createFolioApi(mockIpcRenderer)
    const eventSubscribers: Array<[keyof FolioApi, string, unknown]> = [
      ['onLockStateChanged', IPC_EVENTS.LOCK_STATE_CHANGED, { isLocked: true, sessionEpoch: 2 }],
      ['onDbHealthChanged', IPC_EVENTS.DB_HEALTH_CHANGED, { state: 'healthy' }],
      ['onQuotesUpdated', IPC_EVENTS.QUOTES_UPDATED, { updatedCount: 3 }],
      ['onAlertTriggered', IPC_EVENTS.ALERT_TRIGGERED, { id: 'ae-1' }],
      ['onPrivacyBlurChanged', IPC_EVENTS.PRIVACY_BLUR_CHANGED, true],
      [
        'onMcpApprovalRequested',
        IPC_EVENTS.MCP_APPROVAL_REQUESTED,
        { approvalId: 'appr-1', toolName: 'destructive_delete_entity', riskLevel: 'high', status: 'pending' }
      ],
      [
        'onAgentStreamEvent',
        IPC_EVENTS.AGENT_STREAM_EVENT,
        { runId: 'run-1', kind: 'analysis', phase: 'delta', provider: 'codex', chunkText: 'hi', elapsedMs: 120, timestampIso: '2026-12-14T00:00:00.000Z' }
      ],
      [
        'onBrokerDropFolderEvent',
        IPC_EVENTS.BROKER_SYNC_DROP_FOLDER_EVENT,
        { provider: 'firstrade', fileName: 'trades.csv', detectedAt: '2026-12-14T00:00:00.000Z', fileSizeBytes: 512, fileExt: '.csv' }
      ],
      [
        'onSchwabCallbackEvent',
        IPC_EVENTS.BROKER_SYNC_SCHWAB_CALLBACK_EVENT,
        { code: 'auth-code-1', state: 'csrf-1', callbackUrl: 'http://127.0.0.1:8182/callback?code=auth-code-1&state=csrf-1', capturedAt: '2026-12-14T00:00:00.000Z', captureSource: 'loopback_listener' }
      ],
      ['onTrayAction', IPC_EVENTS.TRAY_ACTION, 'quick_record'],
      [
        'onBrokerTradeApprovalRequested',
        IPC_EVENTS.BROKER_TRADE_APPROVAL_REQUESTED,
        { approvalId: 'bta-1', nonce: 'nonce-1', status: 'pending', source: 'ui', mode: 'demo' }
      ],
      [
        'onBrokerIbkrRepliesUpdated',
        IPC_EVENTS.BROKER_IBKR_REPLIES_UPDATED,
        [{ approvalId: 'bta-1', replyId: 'reply-1', nonce: 'nonce-1', stepNumber: 1 }]
      ],
      [
        'onLanDraftReceived',
        IPC_EVENTS.SYNC_LAN_DRAFT_RECEIVED,
        {
          draftId: '11111111-1111-4111-8111-111111111111',
          deviceId: 'abc12345',
          seq: 1,
          fileName: 'draft-20261215T000000Z-abc12345-0001-000000000000.gsdraft',
          receivedAt: '2026-12-15T00:00:00.000Z',
          sizeBytes: 512,
          pendingReviewCount: 1
        }
      ],
      [
        'onLedgerMutated',
        IPC_EVENTS.LEDGER_MUTATED,
        {
          reason: 'mcp_write',
          source: 'mcp',
          ledgerGeneration: 2,
          undoEntryId: 'undo-1',
          affectedEventIds: ['ev-1'],
          occurredAt: '2026-12-15T00:00:00.000Z'
        }
      ],
      [
        'onAgentUiCommand',
        IPC_EVENTS.AGENT_UI_COMMAND,
        {
          commandId: 'cmd-1',
          action: 'navigate',
          view: 'dashboard',
          issuedAt: '2026-12-15T00:00:00.000Z'
        }
      ],
      [
        'onAgentTakeoverState',
        IPC_EVENTS.AGENT_TAKEOVER_STATE,
        {
          active: true,
          actorLabel: 'MCP Agent',
          autonomyMode: 'full_delegation_with_undo',
          currentTaskZh: '正在核查',
          currentTaskEn: 'Auditing',
          lastUndoEntryId: null,
          lastUndoSummaryZh: null,
          lastUndoSummaryEn: null,
          paused: false,
          updatedAt: '2026-12-15T00:00:00.000Z'
        }
      ],
      [
        'onRuntimeHealthEvent',
        IPC_EVENTS.RUNTIME_HEALTH_EVENT,
        {
          id: 'ev-1',
          occurredAt: '2026-12-15T00:00:00.000Z',
          kind: 'quote_degraded',
          severity: 'warn',
          code: 'QUOTE_FALLBACK',
          source: 'quotes',
          summaryZh: '行情回退',
          summaryEn: 'Quote fallback'
        }
      ]
    ]

    expect(eventSubscribers.length).toBe(Object.keys(IPC_EVENTS).length)

    for (const [methodName, expectedEvent, samplePayload] of eventSubscribers) {
      const cb1 = vi.fn()
      const cb2 = vi.fn()
      const sub = api[methodName] as (cb: (p: unknown) => void) => () => void

      const unsub1 = sub(cb1)
      const unsub2 = sub(cb2)

      const listeners = mockIpcListeners.get(expectedEvent)
      expect(listeners?.size).toBe(2)

      // Emit with fake Electron IpcRendererEvent as first arg — callbacks must receive ONLY payload!
      const fakeElectronEvent = { sender: { id: 999 } }
      for (const listener of Array.from(listeners ?? [])) {
        listener(fakeElectronEvent, samplePayload)
      }
      expect(cb1).toHaveBeenCalledTimes(1)
      expect(cb1).toHaveBeenCalledWith(samplePayload)
      expect(cb2).toHaveBeenCalledTimes(1)
      expect(cb2).toHaveBeenCalledWith(samplePayload)

      // Unsubscribing cb1 MUST leave cb2 intact
      unsub1()
      expect(mockIpcListeners.get(expectedEvent)?.size).toBe(1)

      for (const listener of Array.from(mockIpcListeners.get(expectedEvent) ?? [])) {
        listener(fakeElectronEvent, samplePayload)
      }
      expect(cb1).toHaveBeenCalledTimes(1)
      expect(cb2).toHaveBeenCalledTimes(2)

      unsub2()
      expect(mockIpcListeners.get(expectedEvent)?.size).toBe(0)
    }
  })
})

describe('DesktopShell security helpers (CSP, Explorer path whitelist, Tray & Power/Idle lock)', () => {
  it('builds strict packaged CSP forbidding external connect-src and restricts dev CSP to localhost only', () => {
    const packagedCsp = buildContentSecurityPolicy({ isPackaged: true })
    expect(packagedCsp).toContain("default-src 'self'")
    expect(packagedCsp).toContain("connect-src 'none'")
    expect(packagedCsp).toContain("object-src 'none'")
    expect(packagedCsp).toContain("frame-ancestors 'none'")
    expect(packagedCsp).not.toContain('unsafe-eval')
    expect(packagedCsp).not.toContain('http://')
    expect(packagedCsp).not.toContain('https://')

    // Dev localhost origin allows HMR ws + localhost
    const devCsp = buildContentSecurityPolicy({
      isPackaged: false,
      devOrigin: 'http://localhost:5173'
    })
    expect(devCsp).toContain('connect-src')
    expect(devCsp).toContain('http://localhost:5173')
    expect(devCsp).toContain('ws://localhost:5173')

    // Non-localhost devOrigin MUST fall back to strict packaged CSP (no external origins!)
    const maliciousDevCsp = buildContentSecurityPolicy({
      isPackaged: false,
      devOrigin: 'https://evil.example.com'
    })
    expect(maliciousDevCsp).toContain("connect-src 'none'")
    expect(maliciousDevCsp).not.toContain('evil.example.com')

    // attachCspHeaderPolicy overwrites existing headers cleanly
    let capturedHandler: ((details: { responseHeaders?: Record<string, string[]> }, cb: (res: { responseHeaders?: Record<string, string[]> }) => void) => void) | null = null
    attachCspHeaderPolicy(
      {
        webRequest: {
          onHeadersReceived: (listener) => {
            capturedHandler = listener
          }
        }
      },
      { isPackaged: true }
    )
    expect(capturedHandler).not.toBeNull()
    let returnedHeaders: Record<string, string[]> | undefined
    capturedHandler!(
      { responseHeaders: { 'content-security-policy': ['default-src *'], 'X-Test': ['1'] } },
      (res) => {
        returnedHeaders = res.responseHeaders
      }
    )
    expect(returnedHeaders?.['Content-Security-Policy']).toEqual([packagedCsp])
    expect(returnedHeaders?.['content-security-policy']).toBeUndefined()
    expect(returnedHeaders?.['X-Test']).toEqual(['1'])
  })

  it('strictly whitelists %APPDATA%\\Gildstep subdirectories and rejects path traversal, System32, UNC & sibling prefixes', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-shell-test-'))
    try {
      const userDataDir = path.join(tmpRoot, 'Gildstep')
      const paths: FolioStoragePaths = resolveStoragePaths(userDataDir)
      fs.mkdirSync(paths.corruptedBackupsDir, { recursive: true })
      fs.mkdirSync(paths.logsDir, { recursive: true })

      // Allowed targets (real profile)
      expect(
        isAllowedExplorerPath(resolveExplorerTargetPath('backups', paths, 'real'), paths, {
          role: 'backups',
          activeProfile: 'real'
        })
      ).toBe(true)
      expect(
        isAllowedExplorerPath(resolveExplorerTargetPath('logs', paths, 'real'), paths, {
          role: 'logs',
          activeProfile: 'real'
        })
      ).toBe(true)
      expect(
        isAllowedExplorerPath(resolveExplorerTargetPath('corrupted', paths, 'real'), paths, {
          role: 'corrupted',
          activeProfile: 'real'
        })
      ).toBe(true)
      expect(
        isAllowedExplorerPath(path.join(paths.corruptedBackupsDir, 'corrupted-20261211-001'), paths, {
          role: 'corrupted',
          activeProfile: 'real'
        })
      ).toBe(true)

      // Invariant: Demo shortcuts resolve strictly inside backups/demo/ and cannot access real backups/corrupted!
      const demoBackups = resolveExplorerTargetPath('backups', paths, 'demo')
      const demoCorrupted = resolveExplorerTargetPath('corrupted', paths, 'demo')
      expect(demoBackups).toBe(paths.demoBackupsDir)
      expect(demoCorrupted).toBe(path.join(paths.demoBackupsDir, 'corrupted'))
      expect(
        isAllowedExplorerPath(demoBackups, paths, { role: 'backups', activeProfile: 'demo' })
      ).toBe(true)
      expect(
        isAllowedExplorerPath(paths.autoBackupsDir, paths, { role: 'backups', activeProfile: 'demo' })
      ).toBe(false)
      expect(
        isAllowedExplorerPath(paths.corruptedBackupsDir, paths, { role: 'corrupted', activeProfile: 'demo' })
      ).toBe(false)
      // Cross-role rejection: logs path rejected when role is 'backups'
      expect(
        isAllowedExplorerPath(paths.logsDir, paths, { role: 'backups', activeProfile: 'real' })
      ).toBe(false)

      // Junction escape inside backups pointing to sibling dataDir MUST be rejected!
      fs.mkdirSync(paths.dataDir, { recursive: true })
      const junctionPath = path.join(paths.backupsDir, 'escape-junction')
      try {
        fs.symlinkSync(paths.dataDir, junctionPath, 'junction')
        expect(
          isAllowedExplorerPath(junctionPath, paths, { role: 'backups', activeProfile: 'real' })
        ).toBe(false)
      } catch {
        // Skip symlink assertion only if OS disallows creating junctions
      }

      // Rejected escapes & arbitrary shell paths
      expect(isAllowedExplorerPath('C:\\Windows\\System32', paths)).toBe(false)
      expect(isAllowedExplorerPath('C:\\Windows\\System32\\cmd.exe', paths)).toBe(false)
      expect(isAllowedExplorerPath(path.join(paths.backupsDir, '..', '..', 'OtherDir'), paths)).toBe(false)
      expect(isAllowedExplorerPath(`${userDataDir}Evil\\backups`, paths)).toBe(false)
      expect(isAllowedExplorerPath('\\\\attacker\\share\\evil', paths)).toBe(false)
      expect(isAllowedExplorerPath('https://evil.example.com', paths)).toBe(false)
      expect(isAllowedExplorerPath('', paths)).toBe(false)
      expect(isAllowedExplorerPath(`${paths.backupsDir}\0evil`, paths)).toBe(false)
      // Security dir (lock-config.json) is intentionally NOT opened via Explorer whitelist
      expect(isAllowedExplorerPath(paths.securityDir, paths)).toBe(false)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('prefers Gildstep bridge settings and accepts legacy clients without overriding an explicit empty token', () => {
    const legacy = { FOLIO_MCP_PORT: '19451', FOLIO_MCP_TOKEN: 'old' }
    expect(readStdioBridgeConfig(legacy)).toEqual({ port: 19451, token: 'old', timeoutMs: 95000 })
    expect(readStdioBridgeConfig({
      ...legacy, GILDSTEP_MCP_TOKEN: 'new', GILDSTEP_MCP_PORT: '19452', GILDSTEP_MCP_TIMEOUT_MS: '120000'
    })).toEqual({ port: 19452, token: 'new', timeoutMs: 120000 })
    expect(readStdioBridgeConfig({ ...legacy, GILDSTEP_MCP_TOKEN: '' })).toBeNull()
    expect(readStdioBridgeConfig({ ...legacy, GILDSTEP_MCP_PORT: '19450x' })).toBeNull()
  })

  it.each([
    { pin: false, lockOnSystemSleep: true },
    { pin: true, lockOnSystemSleep: false },
    { pin: true, lockOnSystemSleep: true }
  ])('rotates the MCP bearer on both OS events with PIN=$pin, sleep lock=$lockOnSystemSleep', async ({ pin, lockOnSystemSleep }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-power-test-'))
    let dispose: (() => void) | undefined
    try {
      const lockStore = new DeviceLockStore(resolveLockConfigPath(root))
      if (pin) await lockStore.setupPin('246810')
      const guard = new SecurityGuard({ lockStore, getTrustedMainFrame: () => null, isPackaged: true })
      const mcp = new McpService({
        securityDir: root, guard,
        withAuthorizedRepos: () => { throw new Error('Unexpected ledger access') }
      })
      const pm = Object.assign(new EventEmitter(), { getSystemIdleTime: () => 0 })
      const cancelled = vi.fn()
      dispose = wirePowerAndIdleLock({
        powerMonitor: pm, guard, mcpService: mcp, onPowerLockOrSuspend: cancelled,
        getSettings: () => ({ lockOnSystemSleep, autoLockIdleMinutes: 0 })
      })
      for (const event of ['lock-screen', 'suspend']) {
        if (guard.isLocked()) await guard.unlock('246810')
        const before = mcp.rotateToken()
        const pending = new AbortController()
        mcp['inFlightControllers'].add(pending)
        pm.emit(event)
        expect(pending.signal.aborted).toBe(true)
        expect(mcp.getStatus().permissionEpoch).toBeGreaterThan(before.permissionEpoch)
        expect(mcp['httpToken']).toBeTruthy()
        expect(mcp['httpToken']).not.toBe(before.token)
        expect(guard.isLocked()).toBe(pin && lockOnSystemSleep)
      }
      expect(cancelled).toHaveBeenCalledTimes(2)
    } finally {
      dispose?.()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('gates Tray actions through SecurityGuard and wires powerMonitor sleep/lock-screen + idle timeout lock', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-tray-test-'))
    try {
      const lockStore = new DeviceLockStore(resolveLockConfigPath(tmpRoot))
      await lockStore.setupPin('246810')
      const guard = new SecurityGuard({
        lockStore,
        getTrustedMainFrame: () => null,
        isPackaged: true
      })

      const onShowWindow = vi.fn()
      const onRefreshQuotes = vi.fn()
      const onRequestQuit = vi.fn()

      const triggerClick = (
        item: { click?: (menuItem: never, browserWindow: never, event: never) => void } | undefined
      ): void => {
        item?.click?.(undefined as never, undefined as never, undefined as never)
      }

      // Locked state: sync quotes, toggle privacy, lock are DISABLED and clicking does nothing
      const lockedMenu = buildTrayMenuTemplate({
        guard,
        onShowWindow,
        onRefreshQuotes,
        onRequestQuit
      })
      const syncItemLocked = lockedMenu.find((i) => i.label === '立即同步行情')
      const privacyItemLocked = lockedMenu.find((i) => i.label?.includes('隐私脱敏'))
      const lockItemLocked = lockedMenu.find((i) => i.label === '锁定应用')
      expect(syncItemLocked?.enabled).toBe(false)
      expect(privacyItemLocked?.enabled).toBe(false)
      expect(lockItemLocked?.enabled).toBe(false)
      triggerClick(syncItemLocked)
      expect(onRefreshQuotes).not.toHaveBeenCalled()

      // Unlocked state: tray actions are enabled and invoke handlers cleanly
      await guard.unlock('246810')
      const unlockedMenu = buildTrayMenuTemplate({
        guard,
        onShowWindow,
        onRefreshQuotes,
        onRequestQuit
      })
      const syncItemUnlocked = unlockedMenu.find((i) => i.label === '立即同步行情')
      const privacyItemUnlocked = unlockedMenu.find((i) => i.label?.includes('隐私脱敏'))
      const lockItemUnlocked = unlockedMenu.find((i) => i.label === '锁定应用')
      expect(syncItemUnlocked?.enabled).toBe(true)
      expect(privacyItemUnlocked?.enabled).toBe(true)
      expect(lockItemUnlocked?.enabled).toBe(true)

      triggerClick(syncItemUnlocked)
      expect(onRefreshQuotes).toHaveBeenCalledTimes(1)

      triggerClick(privacyItemUnlocked)
      expect(guard.isPrivacyBlurred()).toBe(true)

      triggerClick(lockItemUnlocked)
      expect(guard.isLocked()).toBe(true)

      // Wire powerMonitor & idle timeout lock
      await guard.unlock('246810')
      const pmListeners = new Map<string, Set<() => void>>()
      let idleSeconds = 0
      const pm: PowerMonitorLike = {
        on: (ev: 'lock-screen' | 'suspend' | 'resume', cb: () => void) => {
          const s = pmListeners.get(ev) ?? new Set()
          s.add(cb)
          pmListeners.set(ev, s)
        },
        removeListener: (ev: 'lock-screen' | 'suspend' | 'resume', cb: () => void) => {
          pmListeners.get(ev)?.delete(cb)
        },
        getSystemIdleTime: () => idleSeconds
      }

      const onSystemResume = vi.fn()
      const idleCallbacks: Array<() => void> = []
      const dispose = wirePowerAndIdleLock({
        powerMonitor: pm,
        mcpService: null,
        guard,
        getSettings: () => ({ lockOnSystemSleep: true, autoLockIdleMinutes: 5 }),
        onSystemResume,
        setIntervalFn: ((cb: () => void) => {
          idleCallbacks.push(cb)
          return 1 as unknown as ReturnType<typeof setInterval>
        }) as unknown as typeof setInterval,
        clearIntervalFn: vi.fn() as unknown as typeof clearInterval
      })

      // Suspend locks app; resume triggers sleep catch-up callback
      for (const cb of pmListeners.get('suspend') ?? []) cb()
      expect(guard.isLocked()).toBe(true)
      for (const cb of pmListeners.get('resume') ?? []) cb()
      expect(onSystemResume).toHaveBeenCalledTimes(1)

      // Unlock, then lock-screen locks app
      await guard.unlock('246810')
      for (const cb of pmListeners.get('lock-screen') ?? []) cb()
      expect(guard.isLocked()).toBe(true)

      // Unlock, then idle timeout >= 300s locks app
      await guard.unlock('246810')
      expect(idleCallbacks).toHaveLength(1)
      idleSeconds = 299
      idleCallbacks[0]()
      expect(guard.isLocked()).toBe(false)

      idleSeconds = 300
      idleCallbacks[0]()
      expect(guard.isLocked()).toBe(true)

      dispose()
      expect(pmListeners.get('suspend')?.size).toBe(0)
      expect(pmListeners.get('lock-screen')?.size).toBe(0)
      expect(pmListeners.get('resume')?.size).toBe(0)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
