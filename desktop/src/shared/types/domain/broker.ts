// Multi-broker read-only sync, OAuth/drop-folder watchers & OCR import domain types.

import type {
  BrokerNormalizedOptionPosition,
  BrokerOptionPutCall,
  BrokerOptionSide,
  BrokerOptionStrategyHint,
  ParsedOccOptionSymbol
} from '../../engine/brokerSyncParsers'
import type {
  AssetClass,
  CredentialSecretState,
  CurrencyCode,
  Market,
  PriceUnit
} from './core'
import type { LedgerEventType } from './portfolio'

export type {
  BrokerNormalizedOptionPosition,
  BrokerOptionPutCall,
  BrokerOptionSide,
  BrokerOptionStrategyHint,
  ParsedOccOptionSymbol
}

export const OCR_ENGINE_MODES = ['local_tesseract', 'ollama_local', 'byok_multimodal'] as const

export type OcrEngineMode = (typeof OCR_ENGINE_MODES)[number]

export interface OcrSettingsRecord {
  engineMode: OcrEngineMode
  tesseractPath: string | null
  tesseractLang: string
  ollamaBaseUrl: string
  ollamaModel: string
  byokEnabled: boolean
  byokEndpointUrl: string
  byokModel: string
  hasByokApiKey: boolean
  safeStorageAvailable: boolean
  byokCredentialState?: CredentialSecretState
  secretError?: string | null
}

export interface UpdateOcrSettingsInput {
  engineMode?: OcrEngineMode
  tesseractPath?: string | null
  tesseractLang?: string
  ollamaBaseUrl?: string
  ollamaModel?: string
  byokEnabled?: boolean
  byokEndpointUrl?: string
  byokModel?: string
  byokApiKey?: string | null
  clearByokApiKey?: boolean
}

export interface OcrCandidateRow {
  rowIndex: number
  symbol: string | null
  name: string
  quantityText: string | null
  priceText: string | null
  amountText: string | null
  eventTypeGuess: LedgerEventType | 'CALIBRATION'
  currencyGuess: CurrencyCode
  confidence: 'high' | 'medium' | 'low'
  rawLine: string
}

export interface OcrParseResult {
  engineUsed: OcrEngineMode
  status: 'ok' | 'unavailable' | 'error'
  message: string
  imageWidth?: number
  imageHeight?: number
  rawTextPreview: string
  candidates: OcrCandidateRow[]
  csvTextForPreview: string
  externalHostUsed: string | null
}

export interface OcrWatchlistCandidate {
  symbol: string
  market: Market
  name: string
  currency: CurrencyCode
  priceUnit: PriceUnit
  assetClass: AssetClass
  targetBuyPriceScaled: number | null
  confidence: 'high' | 'medium'
  sourceLine: string
}

export interface OcrWatchlistBatchImportRequest {
  rawText: string
  commit?: boolean
  previewToken?: string | null
}

export interface OcrWatchlistBatchImportResult {
  extractedCount: number
  addedCount: number
  skippedDuplicatesCount: number
  candidates: OcrWatchlistCandidate[]
  addedSymbols: string[]
  previewToken?: string | null
  failedCount?: number
  errorMessages?: string[]
}

export const BROKER_SYNC_PROVIDER_IDS = ['ibkr', 'schwab', 'firstrade'] as const

export type BrokerSyncProviderId = (typeof BROKER_SYNC_PROVIDER_IDS)[number]

export interface BrokerSyncConnectionStatus {
  provider: BrokerSyncProviderId
  configured: boolean
  supportsApiSync: boolean
  targetAccountId: string | null
  hasTokenOrSecret: boolean
  ibkrQueryId: string | null
  schwabAccountHash: string | null
  schwabTokenExpiresAt: string | null
  firstradeDropFolderPath: string | null
  lastSyncedAt: string | null
  lastSyncSummary: string | null
}

export interface UpdateBrokerSyncConfigInput {
  provider: BrokerSyncProviderId
  targetAccountId?: string | null
  ibkrFlexToken?: string
  ibkrQueryId?: string | null
  schwabClientId?: string
  schwabClientSecret?: string
  schwabRefreshToken?: string
  schwabAccessToken?: string
  schwabAccountHash?: string | null
  firstradeDropFolderPath?: string | null
  clearSecrets?: boolean
}

export interface BrokerParsedPosition {
  symbol: string
  market: Market
  name: string
  currency: CurrencyCode
  quantityScaled: number
  costPriceScaled: number | null
  marketPriceScaled: number | null
  marketValueMinor: number | null
  brokerAccountId?: string | null
  externalIdAuthoritative?: boolean
  secondaryExternalIds?: string[]
  authoritativeIdKeys?: string[]
}

export interface BrokerParsedTransaction {
  externalId: string
  eventDate: string
  eventType: LedgerEventType
  symbol: string | null
  market: Market | null
  name: string | null
  currency: CurrencyCode
  quantityScaled: number | null
  unitPriceScaled: number | null
  grossAmountMinor: number
  feeMinor: number
  taxMinor: number
  notes: string
  contentFingerprint: string
  brokerAccountId?: string | null
  externalIdAuthoritative?: boolean
  secondaryExternalIds?: string[]
  authoritativeIdKeys?: string[]
}

export interface BrokerParsedCashBalance {
  currency: CurrencyCode
  balanceMinor: number
  brokerAccountId?: string | null
  externalIdAuthoritative?: boolean
  secondaryExternalIds?: string[]
  authoritativeIdKeys?: string[]
}

export interface BrokerReconciliationPositionDiff {
  symbol: string
  market: Market
  name: string
  currency: CurrencyCode
  brokerQuantityScaled: number
  localQuantityScaled: number
  deltaQuantityScaled: number
  status: 'matched' | 'qty_mismatch' | 'missing_locally' | 'extra_locally'
}

export interface BrokerReconciliationCashDiff {
  currency: CurrencyCode
  brokerBalanceMinor: number
  localBalanceMinor: number
  deltaMinor: number
  status: 'matched' | 'mismatch'
}

export interface BrokerReconciliationTxItem {
  index: number
  tx: BrokerParsedTransaction
  duplicate: boolean
  selectedByDefault: boolean
  skipReason: string | null
  status?: 'new' | 'duplicate' | 'conflict'
  reconcileRequired?: boolean
}

export interface BrokerSyncPreviewResult {
  previewToken: string
  provider: BrokerSyncProviderId
  sourceLabel: string
  targetAccountId: string
  fetchedAt: string
  totalTransactionsParsed: number
  newTransactionsCount: number
  duplicateTransactionsCount: number
  /** Count of newly discovered authoritative broker aliases on skipped duplicates awaiting persistence. */
  newAliasCount?: number
  /** Count of incoming rows sharing an authoritative broker ID with contradictory economics (quarantined). */
  conflictTransactionsCount?: number
  transactions: BrokerReconciliationTxItem[]
  positionDiffs: BrokerReconciliationPositionDiff[]
  cashDiffs: BrokerReconciliationCashDiff[]
  optionPositions?: BrokerNormalizedOptionPosition[]
  warnings: string[]
}

export interface BrokerSyncCommitInput {
  previewToken: string
  selectedTxIndices: number[]
  applyCashCalibration?: boolean
}

export interface BrokerSyncCommitResult {
  provider: BrokerSyncProviderId
  targetAccountId: string
  importedTxCount: number
  skippedCount: number
  calibratedCurrencies: CurrencyCode[]
  syncedAt: string
}

export interface BrokerSyncStatusSnapshot {
  providers: BrokerSyncConnectionStatus[]
  safeStorageAvailable: boolean
}

export type SchwabOAuthListenerMode =
  | 'http_loopback'
  | 'https_loopback_self_signed'
  | 'manual_https_paste_fallback'

export interface SchwabOAuthCallbackEvent {
  code: string
  state: string
  callbackUrl: string
  capturedAt: string
  captureSource: 'loopback_listener' | 'manual_paste'
}

export interface StartSchwabOAuthCallbackListenerInput {
  redirectUri?: string
  expectedState?: string
  timeoutMs?: number
  autoGenerateTls?: boolean
}

export interface StartSchwabOAuthCallbackListenerResult {
  listening: boolean
  listenerMode: SchwabOAuthListenerMode
  bindHost: '127.0.0.1'
  port: number
  callbackUrl: string
  manualPasteFallbackAvailable: boolean
  notice: string
  startedAt: string
  expiresAt: string
}

export interface SchwabOAuthCallbackListenerStatus {
  active: boolean
  listening: boolean
  listenerMode: SchwabOAuthListenerMode | null
  bindHost: '127.0.0.1' | null
  port: number | null
  callbackUrl: string | null
  manualPasteFallbackAvailable: boolean
  notice: string | null
  startedAt: string | null
  expiresAt: string | null
}

export type FirstradeDropFolderExt = '.csv' | '.ofx' | '.qfx'

export interface FirstradeDropFolderEvent {
  provider: 'firstrade'
  fileName: string
  detectedAt: string
  fileSizeBytes: number
  fileExt: FirstradeDropFolderExt
}

export interface SetFirstradeWatcherInput {
  enabled: boolean
  folderPath?: string
  debounceMs?: number
}

export interface FirstradeWatcherStatus {
  watching: boolean
  folderPath: string | null
  debounceMs: number
  startedAt: string | null
  lastEventAt: string | null
  lastDetectedFileName: string | null
  eventsEmittedCount: number
  lastError: string | null
}

export interface BrokerWatcherStatusSnapshot {
  schwabListener: SchwabOAuthCallbackListenerStatus
  firstradeWatcher: FirstradeWatcherStatus
}
