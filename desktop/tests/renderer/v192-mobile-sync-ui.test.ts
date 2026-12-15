import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AccountRecord,
  CommitMobileDraftInboxResult,
  DismissMobileDraftInboxResult,
  MobileDraftInboxScanResult,
  MobilePairingPayloadResult,
  MobileProjectionPublishResult,
  SqliteMaintenanceResult,
  SyncMirrorStatusResult
} from '../../src/shared/types/domain'
import type { FolioApi } from '../../src/shared/types/ipc'
import { buildMobilePairingUri } from '../../src/shared/engine/mobileSyncCodec'
import { toMinorUnits } from '../../src/shared/engine/money'
import { generateQrMatrix } from '../../src/shared/engine/qrMatrix'
import { setRendererLocale } from '../../src/renderer/i18n'
import {
  createAppStore,
  INITIAL_SECURITY_STATUS,
  useAppStore
} from '../../src/renderer/stores/useAppStore'
import { MobileSyncCompanionSection } from '../../src/renderer/components/v192/MobileSyncCompanionSection'
import { SettingsView } from '../../src/renderer/views/SettingsView'

const originalStoreInitial = { ...useAppStore.getInitialState() }
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /\p{Extended_Pictographic}/u
const UNRESOLVED_SLOT_RE = /\{\{[^}]+\}\}/

function applyStoreState(
  patch: Partial<ReturnType<typeof useAppStore.getInitialState>>
): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

function makeAccounts(withCanary = false): AccountRecord[] {
  return [
    {
      id: 'acc-real-1',
      name: withCanary ? 'Personal Vault 8362517' : 'Primary Brokerage',
      institution: withCanary ? 'Broker-8362517' : 'Interactive Brokers',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-core',
      notes: null,
      archived: false
    }
  ]
}

function makeSyncStatus(options?: {
  publishEnabled?: boolean
  published?: boolean
}): SyncMirrorStatusResult {
  const publishEnabled = options?.publishEnabled ?? true
  const published = options?.published ?? true
  const mobileProjection = {
    enabled: publishEnabled,
    lastPublishedRevision: published ? 7 : null,
    lastPublishedAt: published ? '2026-12-15T10:30:00.000Z' : null,
    lastPublishedSha256: published
      ? 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890'
      : null,
    lastPublishedFile: published
      ? 'gildstep-mobile-proj-r000007-20261215-103000-abcdef123456.gsproj'
      : null,
    lastPublishedSizeBytes: published ? 18_432 : null,
    acknowledgedDraftIdsCount: published ? 3 : 0
  }
  return {
    settings: {
      enabled: true,
      mode: 'folder',
      folderPath: 'D:\\Sync\\Gildstep',
      webdavUrl: '',
      webdavUsername: '',
      webdavRemoteDir: 'gildstep-sync',
      allowLocalHttpWebdav: false,
      maxSnapshots: 10,
      deviceId: 'dev-desktop-a1b2c3d4',
      deviceName: 'Desktop-A1B2',
      targetIdentity: 'folder:sync-demo',
      hasSavedPassphrase: true,
      hasSavedWebdavPassword: false,
      safeStorageAvailable: true,
      lastSyncedRevision: 7,
      lastSyncedAt: mobileProjection.lastPublishedAt,
      lastSyncedSha256: mobileProjection.lastPublishedSha256,
      lastSyncedFile: mobileProjection.lastPublishedFile,
      publishMobileProjection: publishEnabled,
      mobileProjection
    },
    remoteManifest: null,
    remoteStatus: 'in_sync',
    statusMessage: 'In sync',
    mobileProjection
  }
}

function makePairingPayload(): MobilePairingPayloadResult {
  const sanitizedMeta = {
    protocolVersion: 1 as const,
    appId: 'io.github.suirinx.gildstep' as const,
    channel: 'folder' as const,
    deviceName: 'Gildstep-Desktop-A1B2',
    webdavOrigin: null,
    webdavBasePath: null,
    webdavRemoteDir: null,
    allowLocalHttpWebdav: false,
    folderHint: 'Gildstep',
    cryptoSpec: 'scrypt-16384-8-1-aes-256-gcm' as const,
    passphraseRequiredOnDevice: true as const
  }
  const uri = buildMobilePairingUri(sanitizedMeta)
  return {
    uri,
    qrMatrix: generateQrMatrix(uri, 'M'),
    sanitizedMeta,
    generatedAt: '2026-12-15T10:31:00.000Z'
  }
}

function makeDraftInbox(withCanary = false): MobileDraftInboxScanResult {
  const draftId = withCanary ? 'draft-canary-8362517' : 'draft-mobile-001'
  return {
    scannedAt: '2026-12-15T10:32:00.000Z',
    items: [
      {
        fileName: 'draft-android01-20261215-aabbccddeeff.gsdraft',
        draftId,
        idempotencyKey: 'idem-mobile-001',
        deviceId: 'android-pixel9',
        seq: 1,
        createdAt: '2026-12-15T10:25:00.000Z',
        baseLedgerRevision: 7,
        draftKind: 'transaction_draft',
        payload: {
          eventDate: '2026-12-15',
          currency: 'USD',
          amountMinor: toMinorUnits(withCanary ? 83625.17 : 1250.5, 'USD'),
          eventType: 'BUY',
          symbol: 'VOO',
          market: 'US',
          note: withCanary ? 'Mobile quick buy note 8362517' : 'Mobile quick DCA buy'
        },
        sha256: '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff',
        sizeBytes: 1024,
        status: 'pending'
      }
    ],
    rejectedFiles: [],
    totalFilesScanned: 1,
    pendingCount: 1,
    duplicateSkippedCount: 0
  }
}

function makeSqliteMaintenanceResult(): SqliteMaintenanceResult {
  return {
    ok: true,
    integrityCheck: 'ok',
    integrityMessages: ['ok'],
    walCheckpoint: {
      busy: 0,
      log: 12,
      checkpointed: 12
    },
    dbBytesBefore: 2_097_152,
    dbBytesAfter: 1_572_864,
    reclaimedBytes: 524_288,
    durationMs: 42,
    ranAt: '2026-12-15T10:35:00.000Z',
    profile: 'real'
  }
}

describe('v1.9.2 Mobile Companion Sync, Zero-Secret Pairing QR & SQLite Maintenance UI', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
    useAppStore.setState({
      ...originalStoreInitial,
      security: INITIAL_SECURITY_STATUS
    })
  })

  it('renders .gsproj controls, high-contrast #FFFFFF/#000000 QR SVG, zero-secret URI guarantee, and draft inbox cleanly in en and zh-CN', () => {
    const pairing = makePairingPayload()
    expect(pairing.uri).toMatch(/^gildstep:\/\/pair\/v1\?/)
    expect(pairing.uri.toLowerCase()).not.toContain('passphrase=')
    expect(pairing.uri.toLowerCase()).not.toContain('password=')
    expect(pairing.uri.toLowerCase()).not.toContain('secret=')
    expect(pairing.uri.toLowerCase()).not.toContain('amount')

    applyStoreState({
      activeProfile: 'real',
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      accounts: makeAccounts(false),
      syncMirrorStatus: makeSyncStatus({ publishEnabled: true, published: true }),
      mobilePairingPayload: pairing,
      mobileDraftInbox: makeDraftInbox(false),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const enHtml = renderToStaticMarkup(React.createElement(MobileSyncCompanionSection))
    expect(enHtml).toContain('data-testid="mobile-sync-companion-section"')
    expect(enHtml).toContain('data-testid="mobile-proj-toggle"')
    expect(enHtml).toContain('data-testid="mobile-proj-publish-btn"')
    expect(enHtml).not.toContain('data-testid="mobile-proj-demo-notice"')
    expect(enHtml).toContain('r7')
    expect(enHtml).toContain('18.0 KiB')
    expect(enHtml).toContain('abcdef123456…')

    // Zero-secret pairing QR SVG with explicit high-contrast #FFFFFF / #000000 quiet zone
    expect(enHtml).toContain('data-testid="mobile-pairing-qr-card"')
    expect(enHtml).toContain('data-testid="mobile-pairing-qr-svg"')
    expect(enHtml).toContain('fill="#FFFFFF"')
    expect(enHtml).toContain('fill="#000000"')
    expect(enHtml).toContain('data-testid="mobile-pairing-copy-btn"')
    expect(enHtml).toContain('Strictly Zero Passphrase / Zero Password / Zero Amounts')
    expect(enHtml).toContain('io.github.suirinx.gildstep')

    // Encrypted draft inbox panel
    expect(enHtml).toContain('data-testid="mobile-draft-inbox-panel"')
    expect(enHtml).toContain('data-testid="mobile-draft-scan-btn"')
    expect(enHtml).toContain('data-testid="mobile-draft-commit-btn"')
    expect(enHtml).toContain('data-testid="mobile-draft-dismiss-btn-draft-mobile-001"')
    expect(enHtml).toContain('VOO')
    expect(enHtml).not.toMatch(HAN_RE)
    expect(enHtml).not.toMatch(EMOJI_RE)
    expect(enHtml).not.toMatch(UNRESOLVED_SLOT_RE)

    // Simplified Chinese render check
    applyStoreState({
      localeState: { preference: 'zh-CN', resolvedLocale: 'zh-CN', systemLocale: 'zh-CN' }
    })
    setRendererLocale('zh-CN')
    const zhHtml = renderToStaticMarkup(React.createElement(MobileSyncCompanionSection))
    expect(zhHtml).toContain('移动端协同同步与加密草稿收件箱')
    expect(zhHtml).toContain('二维码严格零口令 / 零密码 / 零金额 — 手机端需单独输入同步口令')
    expect(zhHtml).toContain('核对并合入真实账本')
    expect(zhHtml).not.toMatch(EMOJI_RE)
    expect(zhHtml).not.toMatch(UNRESOLVED_SLOT_RE)
  })

  it('enforces Demo read-only disabled state with calm notice and disabled publish/commit controls', () => {
    applyStoreState({
      activeProfile: 'demo',
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      accounts: makeAccounts(false),
      syncMirrorStatus: makeSyncStatus({ publishEnabled: false, published: false }),
      mobilePairingPayload: makePairingPayload(),
      mobileDraftInbox: makeDraftInbox(false),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const html = renderToStaticMarkup(React.createElement(MobileSyncCompanionSection))
    expect(html).toContain('data-testid="mobile-proj-demo-notice"')
    expect(html).toContain('Demo ledger is read-only for mobile sync')
    expect(html).toMatch(/data-testid="mobile-proj-publish-btn"[^>]*disabled=""/)
    expect(html).toMatch(/data-testid="mobile-draft-commit-btn"[^>]*disabled=""/)
  })

  it('strictly masks privacy canary 8362517 across draft amount, note, account name, and draftId under privacyBlur', () => {
    applyStoreState({
      activeProfile: 'real',
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      accounts: makeAccounts(true),
      syncMirrorStatus: makeSyncStatus({ publishEnabled: true, published: true }),
      mobilePairingPayload: makePairingPayload(),
      mobileDraftInbox: makeDraftInbox(true),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const unmaskedHtml = renderToStaticMarkup(React.createElement(MobileSyncCompanionSection))
    expect(unmaskedHtml).toContain('Personal Vault 8362517')
    expect(unmaskedHtml).toContain('83,625.17')
    expect(unmaskedHtml).toContain('Mobile quick buy note 8362517')
    expect(unmaskedHtml).toContain('data-testid="mobile-draft-dismiss-btn-draft-canary-8362517"')

    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(React.createElement(MobileSyncCompanionSection))
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).toContain('Protected Account #1')
    expect(maskedHtml).toContain('data-testid="mobile-draft-dismiss-btn-masked-0"')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('83,625.17')
    expect(maskedHtml).not.toContain('Personal Vault')
    expect(maskedHtml).not.toContain('Mobile quick buy note')
  })

  it('renders sqlite-maintenance-card & sqlite-maintenance-run-btn inside SettingsView settings-group-data with integrity ok metrics', () => {
    const props = {
      viewScope: 'net_worth' as const,
      groupScopeKey: 'ALL',
      displayCurrency: 'CNY' as const
    }

    // 1. Empty initial state inside settings-group-data
    applyStoreState({
      activeProfile: 'real',
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      lastSqliteMaintenance: null,
      runningSqliteMaintenance: false,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const emptyHtml = renderToStaticMarkup(React.createElement(SettingsView, props))
    const dataGroupIdx = emptyHtml.indexOf('data-testid="settings-group-data"')
    const maintCardIdx = emptyHtml.indexOf('data-testid="sqlite-maintenance-card"')
    const runBtnIdx = emptyHtml.indexOf('data-testid="sqlite-maintenance-run-btn"')
    expect(dataGroupIdx).toBeGreaterThan(-1)
    expect(maintCardIdx).toBeGreaterThan(dataGroupIdx)
    expect(runBtnIdx).toBeGreaterThan(maintCardIdx)
    const maintSectionEnd = emptyHtml.indexOf('</section>', maintCardIdx)
    const maintCardHtml = emptyHtml.slice(maintCardIdx, maintSectionEnd + '</section>'.length)
    expect(maintCardHtml).toContain('Run DB Health Check &amp; Compact (VACUUM)')
    expect(maintCardHtml).toContain('No maintenance run recorded in this session')
    expect(maintCardHtml).not.toMatch(HAN_RE)
    expect(maintCardHtml).not.toMatch(EMOJI_RE)
    expect(maintCardHtml).not.toMatch(UNRESOLVED_SLOT_RE)

    // 2. Populated result state with integrity ok, before/after/reclaimed bytes & WAL summary
    applyStoreState({
      lastSqliteMaintenance: makeSqliteMaintenanceResult()
    })
    const populatedHtml = renderToStaticMarkup(React.createElement(SettingsView, props))
    expect(populatedHtml).toContain('data-testid="sqlite-maintenance-card"')
    expect(populatedHtml).toContain('data-testid="sqlite-maintenance-run-btn"')
    expect(populatedHtml).toContain('2.00 MiB')
    expect(populatedHtml).toContain('1.50 MiB')
    expect(populatedHtml).toContain('512.0 KiB')
    expect(populatedHtml).toContain('Completed in 42 ms · WAL 12/12')

    // 3. Simplified Chinese rendering
    applyStoreState({
      localeState: { preference: 'zh-CN', resolvedLocale: 'zh-CN', systemLocale: 'zh-CN' }
    })
    setRendererLocale('zh-CN')
    const zhSettingsHtml = renderToStaticMarkup(React.createElement(SettingsView, props))
    expect(zhSettingsHtml).toContain('SQLite 数据库健康体检与压缩维护（VACUUM / WAL Checkpoint）')
    expect(zhSettingsHtml).toContain('执行数据库体检与压缩 (VACUUM)')
    expect(zhSettingsHtml).toContain('耗时 42 ms · WAL 已合并 12/12')
    expect(zhSettingsHtml).not.toMatch(EMOJI_RE)
    expect(zhSettingsHtml).not.toMatch(UNRESOLVED_SLOT_RE)
  })

  it('wires all v1.9.2 mobile sync & sqlite maintenance store actions cleanly', async () => {
    const pairing = makePairingPayload()
    const inbox = makeDraftInbox(false)
    const maint = makeSqliteMaintenanceResult()
    const publishResData: MobileProjectionPublishResult = {
      status: 'published',
      manifest: {
        formatVersion: 1,
        packageKind: 'mobile_readonly_projection',
        app: 'Gildstep',
        profile: 'real',
        projectionSchemaVersion: 1,
        sourceLedgerSchemaVersion: 11,
        revision: 8,
        sourceLedgerSha256: 'a'.repeat(64),
        deviceId: 'dev-desktop-a1b2c3d4',
        deviceName: 'Desktop-A1B2',
        updatedAt: '2026-12-15T10:40:00.000Z',
        latestFile: 'gildstep-mobile-proj-r000008-20261215-104000-abcdef123456.gsproj',
        sha256: 'b'.repeat(64),
        sizeBytes: 20480,
        kdf: 'scrypt',
        cipher: 'aes-256-gcm'
      },
      fileName: 'gildstep-mobile-proj-r000008-20261215-104000-abcdef123456.gsproj',
      sha256: 'b'.repeat(64),
      sizeBytes: 20480,
      acknowledgedDraftCount: 1,
      prunedCount: 0,
      message: 'Published'
    }
    const commitResData: CommitMobileDraftInboxResult = {
      committedCount: 1,
      skippedDuplicateCount: 0,
      acknowledgedDraftIds: ['draft-mobile-001'],
      preWriteBackupPath: 'D:\\backups\\pre-write.db',
      receipts: [],
      message: 'Committed 1 draft'
    }
    const dismissResData: DismissMobileDraftInboxResult = {
      draftId: 'draft-mobile-001',
      dismissed: true,
      acknowledgedDraftIds: ['draft-mobile-001'],
      message: 'Dismissed'
    }

    const api = {
      getSyncMirrorStatus: vi.fn(async () => ({ ok: true as const, data: makeSyncStatus() })),
      publishMobileProjectionNow: vi.fn(async () => ({ ok: true as const, data: publishResData })),
      getMobilePairingPayload: vi.fn(async () => ({ ok: true as const, data: pairing })),
      scanMobileDraftInbox: vi.fn(async () => ({ ok: true as const, data: inbox })),
      commitMobileDraftInboxItems: vi.fn(async () => ({ ok: true as const, data: commitResData })),
      dismissMobileDraftInboxItem: vi.fn(async () => ({ ok: true as const, data: dismissResData })),
      runSqliteMaintenance: vi.fn(async () => ({ ok: true as const, data: maint })),
      getSecurityStatus: vi.fn(async () => ({
        ok: true as const,
        data: { ...INITIAL_SECURITY_STATUS, isLocked: true }
      })),
      lock: vi.fn(async () => ({
        ok: true as const,
        data: { ...INITIAL_SECURITY_STATUS, isLocked: true }
      }))
    }

    const store = createAppStore(() => api as unknown as FolioApi)

    const qrRes = await store.getState().getMobilePairingPayload()
    expect(qrRes?.ok).toBe(true)
    expect(store.getState().mobilePairingPayload?.uri).toBe(pairing.uri)

    const pubRes = await store.getState().publishMobileProjectionNow()
    expect(pubRes?.ok).toBe(true)
    expect(store.getState().lastMobileProjectionPublish?.manifest.revision).toBe(8)

    const scanRes = await store.getState().scanMobileDraftInbox()
    expect(scanRes?.ok).toBe(true)
    expect(store.getState().mobileDraftInbox?.pendingCount).toBe(1)

    const dismissRes = await store
      .getState()
      .dismissMobileDraftInboxItem({ draftId: 'draft-mobile-001' })
    expect(dismissRes?.ok).toBe(true)

    const commitRes = await store
      .getState()
      .commitMobileDraftInboxItems({ draftIds: ['draft-mobile-001'] })
    expect(commitRes?.ok).toBe(true)

    const maintRes = await store.getState().runSqliteMaintenance()
    expect(maintRes?.ok).toBe(true)
    expect(store.getState().lastSqliteMaintenance?.integrityCheck).toBe('ok')

    // Locking vault must purge sensitive mobile sync & maintenance state
    await store.getState().lockApp()
    expect(store.getState().mobilePairingPayload).toBeNull()
    expect(store.getState().mobileDraftInbox).toBeNull()
    expect(store.getState().lastMobileProjectionPublish).toBeNull()
    expect(store.getState().lastSqliteMaintenance).toBeNull()
  })
})
