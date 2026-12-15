// Language-neutral v2.0.0 / v2.1.0 mobile companion sync types (GSPROJ v1, GSDRAFT v1),
// zero-secret pairing QR metadata, and SQLite maintenance result contracts for Gildstep v1.9.2.

import type {
  AccountType,
  AssetClass,
  CurrencyCode,
  DisplayCurrencyCode,
  Market,
  ProfileId
} from './core'

export type MobileDraftEventType =
  | 'BUY'
  | 'SELL'
  | 'DIVIDEND'
  | 'INTEREST'
  | 'DIVIDEND_TAX_ADJUSTMENT'
  | 'DRIP'
  | 'FEE'
  | 'SPLIT'
  | 'TRANSFER_INTERNAL'
  | 'TRANSFER_EXTERNAL'
  | 'OPENING_POSITION'
  | 'LEGACY_MATCHED'
  | 'DEPOSIT'
  | 'WITHDRAW'
  | 'CONTRIBUTION'
  | 'REDEMPTION'
  | 'VALUATION'
  | 'FUND_SUBSCRIBE_PENDING'
  | 'FUND_SUBSCRIBE_CONFIRM'
  | 'REPAYMENT'
  | 'CALIBRATION'
  | 'REVERSAL'

export const GSPROJ_MAGIC = 'GSPROJ' as const
export const GSDRAFT_MAGIC = 'GSDRAFT' as const
export const MOBILE_CRYPTO_APP_ID = 'io.github.suirinx.gildstep' as const
export const MOBILE_CRYPTO_SPEC_LABEL = 'scrypt-16384-8-1-aes-256-gcm' as const

export const MOBILE_SCRYPT_N = 16384 as const
export const MOBILE_SCRYPT_R = 8 as const
export const MOBILE_SCRYPT_P = 1 as const
export const MOBILE_KEY_LEN = 32 as const
export const MOBILE_SALT_BYTES = 16 as const
export const MOBILE_IV_BYTES = 12 as const
export const MOBILE_AUTH_TAG_BYTES = 16 as const

export const MOBILE_PROJECTION_SCHEMA_VERSION = 1 as const
export const MOBILE_DRAFT_SCHEMA_VERSION = 1 as const
export const MOBILE_PROJECTION_DIR = 'mobile' as const
export const MOBILE_PROJECTION_MANIFEST_FILENAME = 'projection-manifest.json' as const
export const MOBILE_DRAFT_INBOX_DIR = 'inbox' as const

export const MOBILE_PROJECTION_MANIFEST_MAX_BYTES = 64 * 1024 // 64 KiB
export const MOBILE_PROJECTION_MAX_BYTES = 16 * 1024 * 1024 // 16 MiB
export const MOBILE_PROJECTION_MAX_DECOMPRESSED_BYTES = 32 * 1024 * 1024 // 32 MiB zip-bomb cap
export const MOBILE_DRAFT_MAX_BYTES = 256 * 1024 // 256 KiB per §6.3A

export const MOBILE_DRAFT_FILENAME_REGEX =
  /^draft-[a-zA-Z0-9_-]{8,64}-(\d{8})-[a-f0-9]{12}\.gsdraft$/

export const MOBILE_PROJECTION_FILENAME_REGEX =
  /^gildstep-mobile-proj-r(\d{6,})-\d{8}-\d{6}-[a-f0-9]{12}\.gsproj$/

/** Exact 16 allowlisted plaintext control keys permitted in `mobile/projection-manifest.json` (§6.2A). */
export const MOBILE_PROJECTION_MANIFEST_ALLOWED_KEYS = [
  'formatVersion',
  'packageKind',
  'app',
  'profile',
  'projectionSchemaVersion',
  'sourceLedgerSchemaVersion',
  'revision',
  'sourceLedgerSha256',
  'deviceId',
  'deviceName',
  'updatedAt',
  'latestFile',
  'sha256',
  'sizeBytes',
  'kdf',
  'cipher'
] as const

export const MOBILE_PROJECTION_COMPRESSIONS = ['none', 'gzip'] as const
export type MobileProjectionCompression = (typeof MOBILE_PROJECTION_COMPRESSIONS)[number]

export const MOBILE_DRAFT_KINDS = [
  'transaction_draft',
  'cash_flow_draft',
  'journal_note_draft',
  'reconciliation_flag',
  'edit_activity_draft',
  'reverse_activity_draft'
] as const
export type MobileDraftKind = (typeof MOBILE_DRAFT_KINDS)[number]

// ---------------------------------------------------------------------------
// §6.2 Mobile Read-Only Projection Manifest, Header & Encrypted Payload (GSPROJ v1)
// ---------------------------------------------------------------------------

export interface MobileProjectionManifestV1 {
  formatVersion: 1
  packageKind: 'mobile_readonly_projection'
  app: 'Gildstep'
  profile: 'real'
  projectionSchemaVersion: 1
  sourceLedgerSchemaVersion: number
  revision: number
  sourceLedgerSha256: string
  deviceId: string
  deviceName: string
  updatedAt: string
  latestFile: string
  sha256: string
  sizeBytes: number
  kdf: 'scrypt'
  cipher: 'aes-256-gcm'
}

export interface MobileProjectionHeaderV1 {
  magic: 'GSPROJ'
  version: 1
  kdf: 'scrypt'
  scryptN: 16384
  scryptR: 8
  scryptP: 1
  keyLen: 32
  saltBase64: string
  ivBase64: string
  createdAt: string
  appId: 'io.github.suirinx.gildstep'
  profile: 'real'
  projectionSchemaVersion: 1
  sourceLedgerRevision: number
  sourceLedgerSha256: string
  compression: MobileProjectionCompression
}

export interface MobileProjectionOverview {
  netWorthBaseMinor: number
  totalAssetsBaseMinor: number
  portfolioMarketValueBaseMinor: number
  totalLiabilitiesBaseMinor: number
  dailyChangeBaseMinor: number | null
  dailyChangeRatioBps: number | null
  dailyChangeIsStale: boolean
  fromDate: string | null
  toDate: string | null
  missingFxCurrencies: CurrencyCode[]
}

export interface MobileProjectionCashMetrics {
  cashTotalBaseMinor: number
  cashFrozenBaseMinor: number
  creditCardUnpaidBaseMinor: number
  mandatoryDue30dBaseMinor: number
  trueInvestableCashBaseMinor: number | null
  reserveWindowDays: number
  missingFxCurrencies: CurrencyCode[]
}

export interface MobileProjectionAccountItem {
  id: string
  name: string
  institution: string
  accountType: AccountType
  defaultCurrency: CurrencyCode
  isLiquidCash: boolean
  includeInInvestment: boolean
  groupId: string
  cashTotalMinor: number
  cashFrozenMinor: number
  cashAvailableMinor: number
}

export interface MobileProjectionHoldingItem {
  assetId: string
  accountId: string
  symbol: string
  name: string
  market: Market
  assetClass: AssetClass
  currency: CurrencyCode
  quantityScaled: number
  avgCostUnitPriceScaled: number
  marketPriceScaled: number | null
  costBasisMinor: number
  costBasisBaseMinor: number
  marketValueMinor: number | null
  marketValueBaseMinor: number | null
  unrealizedPnlBaseMinor: number
  returnRatioBps: number | null
  missingPrice: boolean
  missingFx: boolean
}

export interface MobileProjectionObligationItem {
  id: string
  kind: 'credit_card_statement' | 'recurring_obligation'
  title: string
  dueDate: string
  currency: CurrencyCode
  remainingMinor: number
  isOverdue: boolean
  status: string
}

export interface MobileProjectionFxRateItem {
  pair: string
  rateMicros: number
  fetchedAt: string
}

export interface MobileProjectionReturnCalendarDay {
  date: string
  pnlMinor: number
  returnBps: number | null
  closingNetWorthMinor: number
}

export interface MobileProjectionReturnCalendarMonth {
  yearMonth: string
  monthPnlMinor: number
  monthReturnBps: number | null
  winDays: number
  lossDays: number
  days: MobileProjectionReturnCalendarDay[]
}

export interface MobileProjectionReturnCalendar {
  months: MobileProjectionReturnCalendarMonth[]
}

export interface MobileProjectionPerformancePoint {
  date: string
  netWorthMinor: number
  cumulativeReturnBps: number | null
}

export interface MobileProjectionAnnualAttribution {
  year: string
  marketPriceMinor: number
  dividendsInterestMinor: number
  fxImpactMinor: number
  feesTaxMinor: number
  netPnlMinor: number
  reconciled: boolean
}

export interface MobileProjectionActivityItem {
  id: string
  eventDate: string
  eventType: string
  accountId: string
  accountName: string
  symbol?: string
  market?: string
  assetName?: string
  quantityScaled?: string
  priceScaled?: string
  amountMinor: number
  currency: string
  feeMinor: number
  taxMinor: number
  note?: string
  reversible: boolean
}

export interface MobileProjectionWatchlistItem {
  symbol: string
  market: string
  name: string
  lastPrice?: string
  changeBps?: number | null
  currency?: string
}

export interface MobileProjectionGoalSummaryItem {
  id: string
  name: string
  category: string
  currentMinor: number
  targetMinor: number
  currency: string
  targetDate?: string
}

export interface MobileProjectionXrayWarningItem {
  id: string
  severity: string
  title: string
}

export interface MobileProjectionXraySummary {
  score: number
  passedCount: number
  totalCount: number
  topWarnings: MobileProjectionXrayWarningItem[]
}

export interface MobileProjectionResearchBriefItem {
  id: string
  createdAt: string
  title: string
  symbol?: string
  summary: string
  stance?: string
}

export interface MobileProjectionPayloadV1 {
  payloadVersion?: 1 | 2
  generatedAt: string
  asOfDate: string
  baseCurrency: CurrencyCode
  displayCurrency: DisplayCurrencyCode
  privacyDefaultMasked: true
  overview: MobileProjectionOverview
  cashMetrics: MobileProjectionCashMetrics
  accounts: MobileProjectionAccountItem[]
  holdings: MobileProjectionHoldingItem[]
  obligationsUpcoming: MobileProjectionObligationItem[]
  fxRatesSnapshot: MobileProjectionFxRateItem[]
  acknowledgedDraftIds: string[]
  // GSPROJ v1.1 backward-compatible rich mobile fields (payloadVersion === 2)
  returnCalendar?: MobileProjectionReturnCalendar
  performanceSeries?: MobileProjectionPerformancePoint[]
  annualAttribution?: MobileProjectionAnnualAttribution
  recentActivities?: MobileProjectionActivityItem[]
  watchlist?: MobileProjectionWatchlistItem[]
  goalsSummary?: MobileProjectionGoalSummaryItem[]
  xraySummary?: MobileProjectionXraySummary
  latestResearchBriefs?: MobileProjectionResearchBriefItem[]
}

// ---------------------------------------------------------------------------
// §6.3 Encrypted Mobile Draft Inbox Envelope (GSDRAFT v1)
// ---------------------------------------------------------------------------

export interface MobileDraftHeaderV1 {
  magic: 'GSDRAFT'
  version: 1
  kdf: 'scrypt'
  scryptN: 16384
  scryptR: 8
  scryptP: 1
  keyLen: 32
  saltBase64: string
  ivBase64: string
  createdAt: string
  appId: 'io.github.suirinx.gildstep'
  profile: 'real'
  draftSchemaVersion: 1
  deviceId: string
  seq: number
  draftId: string
}

export interface MobileDraftEntryPayload {
  eventDate: string // YYYY-MM-DD
  currency: CurrencyCode
  amountMinor: number
  eventType?: MobileDraftEventType | null
  symbol?: string | null
  market?: Market | null
  quantityScaled?: number | null
  unitPriceScaled?: number | null
  /** Optional v1.1 alias for unitPriceScaled used by edit_activity_draft. */
  priceScaled?: number | null
  feeMinor?: number | null
  taxMinor?: number | null
  accountRefId?: string | null
  assetId?: string | null
  relatedEventId?: string | null
  /** Target ledger event ID for v1.1 edit_activity_draft / reverse_activity_draft. */
  targetEventId?: string | null
  /** Human-entered reason for v1.1 edit_activity_draft / reverse_activity_draft. */
  reason?: string | null
  strategyTag?: string | null
  emotionTag?: string | null
  note?: string | null
}

export interface MobileDraftPayloadV1 {
  draftId: string
  idempotencyKey: string
  deviceId: string
  createdAt: string
  baseLedgerRevision: number
  draftKind: MobileDraftKind
  payload: MobileDraftEntryPayload
}

// ---------------------------------------------------------------------------
// Zero-Secret Pairing QR & Desktop Mobile Sync Service Results
// ---------------------------------------------------------------------------

export interface QrMatrix {
  version: number
  size: number
  modules: boolean[][]
}

export interface MobilePairingSanitizedMeta {
  protocolVersion: 1
  appId: 'io.github.suirinx.gildstep'
  channel: 'folder' | 'webdav'
  deviceName: string
  webdavOrigin: string | null
  webdavBasePath: string | null
  webdavRemoteDir: string | null
  allowLocalHttpWebdav: boolean
  folderHint: string | null
  cryptoSpec: 'scrypt-16384-8-1-aes-256-gcm'
  passphraseRequiredOnDevice: true
}

export interface MobilePairingPayloadResult {
  uri: string
  qrMatrix: QrMatrix
  sanitizedMeta: MobilePairingSanitizedMeta
  generatedAt: string
}

export interface MobileProjectionStatusSummary {
  enabled: boolean
  lastPublishedRevision: number | null
  lastPublishedAt: string | null
  lastPublishedSha256: string | null
  lastPublishedFile: string | null
  lastPublishedSizeBytes: number | null
  acknowledgedDraftIdsCount: number
}

export interface MobileProjectionPublishResult {
  status: 'published'
  manifest: MobileProjectionManifestV1
  fileName: string
  sha256: string
  sizeBytes: number
  acknowledgedDraftCount: number
  prunedCount: number
  message: string
}

export type MobileDraftInboxItemStatus = 'pending' | 'already_acknowledged' | 'dismissed'

export interface MobileDraftInboxItem {
  fileName: string
  draftId: string
  idempotencyKey: string
  deviceId: string
  seq: number
  createdAt: string
  baseLedgerRevision: number
  draftKind: MobileDraftKind
  payload: MobileDraftEntryPayload
  sha256: string
  sizeBytes: number
  status: MobileDraftInboxItemStatus
}

export type MobileDraftRejectReasonCode =
  | 'INVALID_FILENAME'
  | 'FILE_TOO_LARGE'
  | 'SHA256_MISMATCH'
  | 'DECRYPT_FAILED'
  | 'HEADER_PAYLOAD_MISMATCH'
  | 'INVALID_PAYLOAD'
  | 'DUPLICATE_IDEMPOTENCY_KEY'

export interface MobileDraftInboxRejectedFile {
  fileName: string
  reasonCode: MobileDraftRejectReasonCode
  message: string
}

export interface MobileDraftInboxScanResult {
  scannedAt: string
  items: MobileDraftInboxItem[]
  rejectedFiles: MobileDraftInboxRejectedFile[]
  totalFilesScanned: number
  pendingCount: number
  duplicateSkippedCount: number
}

export interface CommitMobileDraftInboxInput {
  draftIds: string[]
  passphrase?: string
  defaultAccountId?: string
}

export interface CommittedMobileDraftReceipt {
  draftId: string
  idempotencyKey: string
  draftKind: MobileDraftKind
  ledgerEventId: string | null
  journalId: string | null
  status: 'committed' | 'skipped_duplicate'
  note: string | null
}

export interface CommitMobileDraftInboxResult {
  committedCount: number
  skippedDuplicateCount: number
  acknowledgedDraftIds: string[]
  preWriteBackupPath: string | null
  receipts: CommittedMobileDraftReceipt[]
  republishedProjection?: MobileProjectionPublishResult | null
  republishError?: string | null
  message: string
}

// ---------------------------------------------------------------------------
// v1.9.5 Opt-In LAN Wi-Fi Two-Way Sync Types (Strict Off-by-Default)
// ---------------------------------------------------------------------------

export const LAN_SYNC_DEFAULT_PORT = 19455 as const
export const LAN_SYNC_IDLE_TIMEOUT_MS = 15 * 60 * 1000 // 15 minutes

export interface LanSyncPairingMeta {
  protocolVersion: 1
  appId: 'io.github.suirinx.gildstep'
  channel: 'lan'
  deviceName: string
  lanUrl: string
  lanToken: string
  cryptoSpec: 'scrypt-16384-8-1-aes-256-gcm'
  passphraseRequiredOnDevice: true
}

export interface LanSyncStatus {
  running: boolean
  lanUrl: string | null
  lanIp: string | null
  port: number
  pairingUri: string | null
  qrMatrix: QrMatrix | null
  startedAt: string | null
  expiresAt: string | null
  idleTimeoutMs: number
  requestsServed: number
  draftsReceivedCount: number
  lastActivityAt: string | null
}

export interface LanSyncStartInput {
  port?: number
  bindHost?: string
  idleTimeoutMs?: number
}

export interface LanSyncDraftReceivedEvent {
  fileName: string
  draftId: string
  deviceId: string
  seq: number
  sizeBytes: number
  receivedAt: string
  pendingReviewCount: number
}

export interface DismissMobileDraftInboxInput {
  draftId: string
  fileName?: string
}

export interface DismissMobileDraftInboxResult {
  draftId: string
  dismissed: boolean
  acknowledgedDraftIds: string[]
  message: string
}

export interface PublishMobileProjectionInput {
  passphrase?: string
}

export interface ScanMobileDraftInboxInput {
  passphrase?: string
}

// ---------------------------------------------------------------------------
// SQLite Maintenance Health Check & Compaction Result
// ---------------------------------------------------------------------------

export interface SqliteMaintenanceResult {
  ok: boolean
  integrityCheck: string
  integrityMessages: string[]
  walCheckpoint: {
    busy: number
    log: number
    checkpointed: number
  }
  dbBytesBefore: number
  dbBytesAfter: number
  reclaimedBytes: number
  durationMs: number
  ranAt: string
  profile?: ProfileId
}
