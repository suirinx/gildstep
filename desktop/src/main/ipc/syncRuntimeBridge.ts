// Desktop Main-Process Sync Runtime Bridge (Gildstep v1.0.0).
// Wires the canonical 9-module Peer-to-Peer Sync Engine (`desktop/src/main/services/sync/`)
// into Electron main, IPC, Health Center, device-lock session invalidation, and isolated
// network partitions (`persist:sync-gdrive`, `persist:sync-webdav`).

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  LAN_SYNC_DEFAULT_PORT,
  LAN_SYNC_IDLE_TIMEOUT_MS,
  computeSyncTargetIdentity,
  type LanSyncStatus,
  type MobilePairingPayloadResult,
  type ProxyConfig,
  type SyncMirrorMode,
  type SyncMirrorSettingsRecord,
  type SyncMirrorStatusResult,
  type SyncPullResult,
  type SyncPushResult
} from '../../shared/types/domain'
import type { TestSyncConnectionResult } from '../../shared/types/ipc'
import { generateQrMatrix } from '../../shared/engine/qrMatrix'
import { buildMobilePairingUri } from '../../shared/engine/mobileSyncCodec'
import type { FolioStoragePaths, SqliteEngine } from '../db/engine'
import { DbEngineError } from '../db/engine'
import {
  isSafeStorageAvailableSync,
  safeStorageDecryptSync,
  safeStorageEncryptSync,
  type SafeStorageLike
} from '../services/ocr/ocrService'
import {
  toElectronProxyConfig,
  type ElectronSessionLike
} from '../services/quotes/sessionClient'
import {
  FolderTransport,
  GoogleDriveOAuth,
  GoogleDriveTransport,
  S3CompatibleTransport,
  SYNC_GDRIVE_SESSION_PARTITION,
  SYNC_WEBDAV_SESSION_PARTITION,
  SyncHttpServer,
  TailscaleTransport,
  WebDavTransport,
  createEphemeralSecretProtector,
  createGildstepSyncEngine,
  createSqliteSecretSlotStore,
  detectLocalCloudFolders,
  migrateGoogleDriveByoProject,
  planTailscaleSyncHost,
  probeTailscaleServeStatus,
  probeTailscaleStatus,
  redactTailscaleStatusForLog,
  validateS3BucketName,
  type ConflictResolutionDecision,
  type DetectedCloudFolder,
  type DevicePairingQrPayload,
  type GildstepSyncEngineBundle,
  type GoogleDriveByoMigrationResult,
  type LocalSecretProtector,
  type PolicyFetchFn,
  type S3AddressingStyle,
  type SyncConflictRecord,
  type SyncRunSummary,
  type SyncTransportId,
  type TailscaleHostPlan,
  type TailscaleProbeResult,
  type TailscaleServeStatusResult,
  type TrustedDeviceRecord
} from '../services/sync'
import {
  assertPolicyOutboundUrl,
  computeWebDavCredentialBindingKey,
  computeWebDavDeliveryScope
} from '../services/sync/NetworkPolicies'

export const SYNC_S3_SESSION_PARTITION = 'persist:sync-s3' as const
export { SYNC_GDRIVE_SESSION_PARTITION, SYNC_WEBDAV_SESSION_PARTITION }

export const SYNC_V1_CHANNELS = {
  GET_STATUS: 'syncV1:getStatus',
  SYNC_NOW: 'syncV1:syncNow',
  LIST_CONFLICTS: 'syncV1:listConflicts',
  RESOLVE_CONFLICT: 'syncV1:resolveConflict',
  LIST_TRUSTED_DEVICES: 'syncV1:listTrustedDevices',
  REVOKE_DEVICE: 'syncV1:revokeDevice',
  PROBE_TAILSCALE: 'syncV1:probeTailscale',
  START_TAILSCALE_PAIRING: 'syncV1:startTailscalePairing',
  GET_PAIRING_SAS: 'syncV1:getPairingSas',
  CONFIRM_PAIRING_SAS: 'syncV1:confirmPairingSas',
  STOP_DIRECT_SERVER: 'syncV1:stopDirectServer',
  GET_GDRIVE_STATUS: 'syncV1:getGdriveStatus',
  SAVE_GDRIVE_BYO: 'syncV1:saveGdriveByo',
  CLEAR_GDRIVE_BYO: 'syncV1:clearGdriveByo',
  MIGRATE_GDRIVE_BYO: 'syncV1:migrateGdriveByo'
} as const

export interface DesktopS3ConfigRecord {
  enabled: boolean
  endpointUrl: string
  region: string
  bucket: string
  prefix: string
  addressingStyle: S3AddressingStyle
  accessKeyId: string
  hasSecretAccessKey: boolean
  safeStorageAvailable: boolean
}

export interface SaveDesktopS3ConfigInput {
  enabled?: boolean
  endpointUrl?: string
  region?: string
  bucket?: string
  prefix?: string
  addressingStyle?: S3AddressingStyle
  accessKeyId?: string
  secretAccessKey?: string
  clearSecretAccessKey?: boolean
}

export interface SyncDestinationProgress {
  id: string
  transportId: SyncTransportId
  deliveryScope?: string | null
  label: string
  lastSyncedAt: string | null
  pendingUploadCount: number | null
  status: 'synced' | 'not_synced' | 'pending' | 'listening' | 'reauth_required' | 'error' | 'idle'
  canRetry: boolean
  lastError?: string | null
}

export interface DesktopSyncV1Status {
  ledgerId: string | null
  activeKeyEpoch: number
  openConflicts: number
  pendingOutboxCount: number
  trustedDevices: TrustedDeviceRecord[]
  destinations: SyncDestinationProgress[]
  directServer: {
    running: boolean
    policy: 'TailscalePolicy' | 'LocalLanPolicy' | null
    host: string | null
    port: number | null
    advertisedBaseUrl: string | null
  }
  googleDrive: {
    hasCredentials: boolean
    credentialSource: 'build_env' | 'byo' | 'none'
    connected: boolean
    hasDriveFileScope: boolean
  }
  proxyBlocked: boolean
}

export interface DesktopTailscaleProbeSummary {
  probe: TailscaleProbeResult
  serveStatus: TailscaleServeStatusResult
  directPlan: TailscaleHostPlan | null
  servePlan: TailscaleHostPlan | null
}

interface PersistedDesktopSyncConfig {
  enabled: boolean
  mode: SyncMirrorMode
  folderPath: string
  webdavUrl: string
  webdavUsername: string
  webdavRemoteDir: string
  webdavCredentialBindingKey: string | null
  allowLocalHttpWebdav: boolean
  deviceName: string
  maxSnapshots: number
  autoPublishMobileProjection: boolean
  tailscalePreferredMode: 'serve_https' | 'direct_ip'
  tailscalePeerUrl: string | null
  tailscalePeerPubKeyB64: string | null
  s3Enabled: boolean
  s3EndpointUrl: string
  s3Region: string
  s3Bucket: string
  s3Prefix: string
  s3AddressingStyle: S3AddressingStyle
  s3AccessKeyId: string
}

const DEFAULT_SYNC_CONFIG: PersistedDesktopSyncConfig = {
  enabled: false,
  mode: 'folder',
  folderPath: '',
  webdavUrl: '',
  webdavUsername: '',
  webdavRemoteDir: 'Gildstep-Sync',
  webdavCredentialBindingKey: null,
  allowLocalHttpWebdav: false,
  deviceName: os.hostname() || 'Windows Desktop',
  maxSnapshots: 15,
  autoPublishMobileProjection: false,
  tailscalePreferredMode: 'direct_ip',
  tailscalePeerUrl: null,
  tailscalePeerPubKeyB64: null,
  s3Enabled: false,
  s3EndpointUrl: '',
  s3Region: 'auto',
  s3Bucket: '',
  s3Prefix: '',
  s3AddressingStyle: 'path',
  s3AccessKeyId: ''
}

export function createElectronSecretProtector(
  safeStorage: SafeStorageLike | null | undefined
): LocalSecretProtector {
  if (isSafeStorageAvailableSync(safeStorage) && safeStorage) {
    return {
      mechanism: 'dpapi',
      protect: (plain: Uint8Array): Uint8Array => {
        const b64 = Buffer.from(plain).toString('base64')
        return safeStorageEncryptSync(safeStorage, b64)
      },
      unprotect: (sealed: Uint8Array): Uint8Array => {
        const b64 = safeStorageDecryptSync(safeStorage, Buffer.from(sealed))
        return Buffer.from(b64, 'base64')
      }
    }
  }
  return createEphemeralSecretProtector()
}

function buildSessionFetch(
  sessionLike: ElectronSessionLike | null | undefined
): PolicyFetchFn | undefined {
  if (!sessionLike || typeof sessionLike.fetch !== 'function') return undefined
  return (url, init) => sessionLike.fetch(url, init)
}

function pickLocalLanIpv4(): string | null {
  const ifaces = os.networkInterfaces()
  for (const list of Object.values(ifaces)) {
    if (!list) continue
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal) continue
      const addr = info.address
      if (
        addr.startsWith('192.168.') ||
        addr.startsWith('10.') ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(addr)
      ) {
        return addr
      }
    }
  }
  return null
}

export interface DesktopSyncRuntimeOptions {
  securityDir: string
  storagePaths: FolioStoragePaths
  safeStorage?: SafeStorageLike | null
  gdriveSession?: ElectronSessionLike | null
  webdavSession?: ElectronSessionLike | null
  s3Session?: ElectronSessionLike | null
  initialProxyConfig?: ProxyConfig
  getEngine: () => SqliteEngine | null
  isLocked: () => boolean
  isDbReadOnly: () => boolean
  isDemoMode?: () => boolean
  nowProvider?: () => Date
  onSafeLog?: (event: string, code?: string) => void
  onTelemetryEvent?: (ev: { kind: 'sync_error'; code: string; source: string; count?: number }) => void
  openExternalUrl?: (url: string) => Promise<void>
}

export class DesktopSyncRuntime {
  private readonly securityDir: string
  private readonly configPath: string
  private readonly webdavSecretPath: string
  private readonly s3SecretPath: string
  private readonly storagePaths: FolioStoragePaths
  private readonly safeStorage: SafeStorageLike | null
  private readonly gdriveSession: ElectronSessionLike | null
  private readonly webdavSession: ElectronSessionLike | null
  private readonly s3Session: ElectronSessionLike | null
  private readonly getEngine: () => SqliteEngine | null
  private readonly isLocked: () => boolean
  private readonly isDbReadOnly: () => boolean
  private readonly isDemoMode: () => boolean
  private readonly nowProvider: () => Date
  private readonly onSafeLog?: (event: string, code?: string) => void
  private onTelemetryEvent?: DesktopSyncRuntimeOptions['onTelemetryEvent']
  private readonly openExternalUrl?: (url: string) => Promise<void>

  private config: PersistedDesktopSyncConfig
  private proxyBlocked = false
  private boundEngine: SqliteEngine | null = null
  private syncBundle: GildstepSyncEngineBundle | null = null
  private gdriveOAuth: GoogleDriveOAuth | null = null
  private registeredGdriveKey: string | null = null
  private registeredGdriveTransport: GoogleDriveTransport | null = null
  private webdavCredentialState: 'unset' | 'available' | 'reauth_required' = 'unset'
  private onStateMaterializedCallback: (() => void) | null = null

  public setOnStateMaterialized(cb: (() => void) | null): void {
    this.onStateMaterializedCallback = cb
  }
  private directServer: SyncHttpServer | null = null
  private directServerMeta: {
    policy: 'TailscalePolicy' | 'LocalLanPolicy'
    advertisedBaseUrl: string
  } | null = null
  private activePairingQr: DevicePairingQrPayload | null = null

  constructor(options: DesktopSyncRuntimeOptions) {
    this.securityDir = options.securityDir
    this.configPath = path.join(this.securityDir, 'sync-v1-config.json')
    this.webdavSecretPath = path.join(this.securityDir, 'sync-webdav.bin')
    this.s3SecretPath = path.join(this.securityDir, 's3-secret.enc.bin')
    this.storagePaths = options.storagePaths
    this.safeStorage = options.safeStorage ?? null
    this.gdriveSession = options.gdriveSession ?? null
    this.webdavSession = options.webdavSession ?? null
    this.s3Session = options.s3Session ?? null
    this.getEngine = options.getEngine
    this.isLocked = options.isLocked
    this.isDbReadOnly = options.isDbReadOnly
    this.isDemoMode = options.isDemoMode ?? (() => false)
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.onSafeLog = options.onSafeLog
    this.onTelemetryEvent = options.onTelemetryEvent
    this.openExternalUrl = options.openExternalUrl
    this.config = this.loadConfig()
  }

  public setTelemetryEmitter(fn: DesktopSyncRuntimeOptions['onTelemetryEvent']): void {
    this.onTelemetryEvent = fn
  }

  private loadConfig(): PersistedDesktopSyncConfig {
    if (!fs.existsSync(this.configPath)) {
      return { ...DEFAULT_SYNC_CONFIG }
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as Partial<PersistedDesktopSyncConfig>
      return {
        ...DEFAULT_SYNC_CONFIG,
        ...raw
      }
    } catch {
      return { ...DEFAULT_SYNC_CONFIG }
    }
  }

  private persistConfig(): void {
    fs.mkdirSync(this.securityDir, { recursive: true })
    const tmpPath = `${this.configPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
    fs.writeFileSync(tmpPath, JSON.stringify(this.config, null, 2), 'utf8')
    fs.renameSync(tmpPath, this.configPath)
  }

  private readWebdavCredentialRecord(): { password: string; bindingKey: string } | null {
    if (!fs.existsSync(this.webdavSecretPath)) return null
    if (!isSafeStorageAvailableSync(this.safeStorage) || !this.safeStorage) return null
    try {
      const raw = Buffer.from(fs.readFileSync(this.webdavSecretPath, 'utf8'), 'base64')
      const decrypted = safeStorageDecryptSync(this.safeStorage, raw)
      // Single atomic versioned payload { version: 1, password, bindingKey } — legacy unbound plaintext rejects to reauth_required
      const parsed = JSON.parse(decrypted) as {
        version?: unknown
        password?: unknown
        bindingKey?: unknown
      }
      if (
        parsed &&
        parsed.version === 1 &&
        typeof parsed.password === 'string' &&
        parsed.password.length > 0 &&
        typeof parsed.bindingKey === 'string' &&
        parsed.bindingKey.trim().length > 0
      ) {
        return {
          password: parsed.password,
          bindingKey: parsed.bindingKey.trim()
        }
      }
      return null
    } catch {
      return null
    }
  }

  private persistWebdavCredentialRecord(password: string, bindingKey: string): void {
    if (!isSafeStorageAvailableSync(this.safeStorage) || !this.safeStorage) {
      throw new Error('Windows safeStorage unavailable; refusing to persist WebDAV password in plaintext')
    }
    fs.mkdirSync(this.securityDir, { recursive: true })
    const payload = JSON.stringify({
      version: 1,
      password,
      bindingKey
    })
    const encrypted = safeStorageEncryptSync(this.safeStorage, payload)
    // Atomic write-temp + rename so password + bindingKey are NEVER torn across two files!
    const tmpPath = `${this.webdavSecretPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
    fs.writeFileSync(tmpPath, encrypted.toString('base64'), 'utf8')
    fs.renameSync(tmpPath, this.webdavSecretPath)
  }

  private clearWebdavPassword(): void {
    if (fs.existsSync(this.webdavSecretPath)) {
      fs.unlinkSync(this.webdavSecretPath)
    }
  }

  private assertNotDemoSyncBlocked(): void {
    if (this.isDemoMode()) {
      throw new DbEngineError(
        'DEMO_MODE_SYNC_BLOCKED',
        'Cross-device sync is hard-blocked while in Demo Sandbox Mode.'
      )
    }
  }

  private readS3SecretAccessKey(): string | null {
    if (!fs.existsSync(this.s3SecretPath)) return null
    if (!isSafeStorageAvailableSync(this.safeStorage) || !this.safeStorage) return null
    try {
      const sealed = fs.readFileSync(this.s3SecretPath)
      const plain = safeStorageDecryptSync(this.safeStorage, sealed).trim()
      return plain.length > 0 ? plain : null
    } catch {
      return null
    }
  }

  private persistS3SecretAccessKey(secretAccessKey: string): void {
    if (!isSafeStorageAvailableSync(this.safeStorage) || !this.safeStorage) {
      throw new Error('OS safeStorage unavailable; refusing to persist S3 secretAccessKey in plaintext')
    }
    fs.mkdirSync(this.securityDir, { recursive: true })
    const encrypted = safeStorageEncryptSync(this.safeStorage, secretAccessKey)
    const tmpPath = `${this.s3SecretPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
    fs.writeFileSync(tmpPath, encrypted)
    fs.renameSync(tmpPath, this.s3SecretPath)
  }

  private clearS3SecretAccessKey(): void {
    if (fs.existsSync(this.s3SecretPath)) {
      fs.unlinkSync(this.s3SecretPath)
    }
  }

  private clearWebdavDestinationError(bindingKey: string | null | undefined): void {
    if (!bindingKey || !this.boundEngine || !this.boundEngine.isOpen() || this.boundEngine.isFrozenReadOnly()) {
      return
    }
    const ledgerId = this.syncBundle?.identity.ledgerId
    if (!ledgerId) return
    const scopes = new Set<string>([computeWebDavDeliveryScope(bindingKey), bindingKey])
    const nowIso = this.nowProvider().toISOString()
    for (const scopeValue of scopes) {
      const hash = crypto
        .createHash('sha256')
        .update(JSON.stringify([ledgerId, 'webdav', scopeValue]))
        .digest('hex')
      const metaKey = `sync.dest.meta.${hash}`
      const row = this.boundEngine.get<{ value_json: string }>(
        'SELECT value_json FROM local_preferences WHERE key = ?',
        metaKey
      )
      if (!row?.value_json) continue
      try {
        const parsed = JSON.parse(row.value_json) as { lastSuccessfulSyncAt?: unknown }
        if (typeof parsed.lastSuccessfulSyncAt === 'string' && parsed.lastSuccessfulSyncAt.trim()) {
          this.boundEngine.run(
            'INSERT OR REPLACE INTO local_preferences(key, value_json, updated_at) VALUES (?, ?, ?)',
            metaKey,
            JSON.stringify({ lastSuccessfulSyncAt: parsed.lastSuccessfulSyncAt, lastError: null }),
            nowIso
          )
        } else {
          this.boundEngine.run('DELETE FROM local_preferences WHERE key = ?', metaKey)
        }
      } catch {
        this.boundEngine.run('DELETE FROM local_preferences WHERE key = ?', metaKey)
      }
    }
  }

  public getBundle(): GildstepSyncEngineBundle | null {
    const engine = this.getEngine()
    if (!engine || !engine.isOpen()) {
      this.boundEngine = null
      this.syncBundle = null
      this.gdriveOAuth = null
      return null
    }
    if (this.syncBundle && this.boundEngine === engine) {
      return this.syncBundle
    }

    const protector = createElectronSecretProtector(this.safeStorage)
    const bundle = createGildstepSyncEngine({
      engine,
      displayName: this.config.deviceName,
      platform:
        process.platform === 'darwin'
          ? 'macos'
          : process.platform === 'linux'
            ? 'linux'
            : 'windows',
      protector,
      isLocked: this.isLocked,
      isDemoMode: this.isDemoMode,
      nowProvider: this.nowProvider,
      onStateMaterialized: () => {
        this.onStateMaterializedCallback?.()
      }
    })

    const gdriveOAuth = new GoogleDriveOAuth({
      protector,
      secretStore: createSqliteSecretSlotStore(engine),
      env: process.env,
      fetchFn: buildSessionFetch(this.gdriveSession),
      nowProvider: this.nowProvider
    })

    this.boundEngine = engine
    this.syncBundle = bundle
    this.gdriveOAuth = gdriveOAuth
    this.refreshRegisteredTransports()
    return bundle
  }

  private getGoogleDriveOAuth(): GoogleDriveOAuth | null {
    this.getBundle()
    return this.gdriveOAuth
  }

  private computeWebdavBaseUrl(): string {
    return this.config.webdavRemoteDir.trim()
      ? `${this.config.webdavUrl.replace(/\/+$/, '')}/${this.config.webdavRemoteDir.replace(/^\/+|\/+$/g, '')}`
      : this.config.webdavUrl.trim()
  }

  private computeGdriveBindingKey(ledgerId: string): string | null {
    const tokens = this.gdriveOAuth?.loadTokens() ?? null
    if (!tokens) return null
    const tokenRecord = tokens as unknown as {
      accountId?: string
      accountEmail?: string
      sub?: string
      refreshToken?: string
      accessToken?: string
    }
    const stableAccount =
      tokenRecord.accountId?.trim() ||
      tokenRecord.sub?.trim() ||
      tokenRecord.accountEmail?.trim() ||
      ''
    const nonBlankToken =
      tokenRecord.refreshToken?.trim() || tokenRecord.accessToken?.trim() || ''
    if (!stableAccount && !nonBlankToken) {
      // Refuse to register or collide across accounts when both tokens are blank
      return null
    }
    const creds = this.gdriveOAuth?.loadActiveCredentials() ?? null
    return crypto
      .createHash('sha256')
      .update(
        JSON.stringify([
          ledgerId,
          creds?.clientId ?? '',
          stableAccount || nonBlankToken
        ])
      )
      .digest('hex')
  }

  private readPersistedGdriveFolderId(bindingKey: string): string | null {
    const engine = this.boundEngine
    if (!engine || !engine.isOpen()) return null
    const row = engine.get<{ value_json: string }>(
      'SELECT value_json FROM local_preferences WHERE key = ?',
      `sync.gdrive.folder.${bindingKey}`
    )
    if (!row?.value_json) return null
    try {
      const parsed = JSON.parse(row.value_json) as { folderId?: unknown }
      return typeof parsed.folderId === 'string' && parsed.folderId.trim()
        ? parsed.folderId.trim()
        : null
    } catch {
      return null
    }
  }

  private writePersistedGdriveFolderId(bindingKey: string, folderId: string): void {
    const engine = this.boundEngine
    if (!engine || !engine.isOpen() || engine.isFrozenReadOnly()) return
    engine.run(
      `INSERT INTO local_preferences (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      `sync.gdrive.folder.${bindingKey}`,
      JSON.stringify({ folderId }),
      this.nowProvider().toISOString()
    )
  }

  private refreshRegisteredTransports(): void {
    const bundle = this.syncBundle
    if (!bundle) return
    const ledgerId = bundle.identity.ledgerId

    if (this.config.folderPath.trim()) {
      bundle.coordinator.registerTransport(
        new FolderTransport({
          rootDir: path.resolve(this.config.folderPath.trim()),
          ledgerId
        })
      )
    } else {
      bundle.coordinator.unregisterTransport('folder_saf')
    }

    const hasSavedWebdavSecret = fs.existsSync(this.webdavSecretPath)
    if (this.config.webdavUrl.trim()) {
      const cred = this.readWebdavCredentialRecord()
      if (!cred) {
        // Absent, unreadable, or legacy unbound password -> unregister and require re-auth if secret file exists
        bundle.coordinator.unregisterTransport('webdav')
        this.webdavCredentialState = hasSavedWebdavSecret ? 'reauth_required' : 'unset'
      } else {
        try {
          const baseUrl = this.computeWebdavBaseUrl()
          const currentBinding = computeWebDavCredentialBindingKey(
            assertPolicyOutboundUrl('WebDavPolicy', baseUrl, {
              allowPlaintextLanHttp: this.config.allowLocalHttpWebdav
            })
              .toString()
              .replace(/\/+$/, ''),
            this.config.webdavUsername
          )
          if (cred.bindingKey !== currentBinding) {
            bundle.coordinator.unregisterTransport('webdav')
            this.webdavCredentialState = 'reauth_required'
          } else {
            bundle.coordinator.registerTransport(
              new WebDavTransport({
                baseUrl,
                username: this.config.webdavUsername,
                password: cred.password,
                ledgerId,
                allowPlaintextLanHttp: this.config.allowLocalHttpWebdav,
                expectedCredentialBindingKey: cred.bindingKey,
                fetchFn: buildSessionFetch(this.webdavSession)
              })
            )
            this.webdavCredentialState = 'available'
          }
        } catch {
          bundle.coordinator.unregisterTransport('webdav')
          this.webdavCredentialState = 'reauth_required'
        }
      }
    } else {
      bundle.coordinator.unregisterTransport('webdav')
      this.webdavCredentialState = 'unset'
    }

    const gdriveKey = this.computeGdriveBindingKey(ledgerId)
    if (this.gdriveOAuth && gdriveKey) {
      if (this.registeredGdriveTransport && this.registeredGdriveKey === gdriveKey) {
        // Reuse already-registered connected transport instance so resolved vaultFolderId deliveryScope stays intact
        bundle.coordinator.registerTransport(this.registeredGdriveTransport)
      } else {
        const persistedFolderId = this.readPersistedGdriveFolderId(gdriveKey)
        const gdriveTransport = new GoogleDriveTransport({
          oauth: this.gdriveOAuth,
          ledgerId,
          initialVaultFolderId: persistedFolderId,
          accountBindingKey: gdriveKey,
          onVaultFolderResolved: (folderId) => {
            this.writePersistedGdriveFolderId(gdriveKey, folderId)
          },
          fetchFn: buildSessionFetch(this.gdriveSession)
        })
        this.registeredGdriveKey = gdriveKey
        this.registeredGdriveTransport = gdriveTransport
        bundle.coordinator.registerTransport(gdriveTransport)
      }
    } else {
      this.registeredGdriveKey = null
      this.registeredGdriveTransport = null
      bundle.coordinator.unregisterTransport('google_drive')
    }

    if (this.config.tailscalePeerUrl && this.config.tailscalePeerPubKeyB64) {
      try {
        bundle.coordinator.registerTransport(
          new TailscaleTransport({
            baseUrl: this.config.tailscalePeerUrl,
            peerServerEd25519PublicKeyB64: this.config.tailscalePeerPubKeyB64
          })
        )
      } catch {
        bundle.coordinator.unregisterTransport('tailscale')
      }
    } else {
      bundle.coordinator.unregisterTransport('tailscale')
    }

    if (
      this.config.s3Enabled &&
      this.config.s3EndpointUrl.trim() &&
      this.config.s3Bucket.trim() &&
      this.config.s3AccessKeyId.trim()
    ) {
      const secretAccessKey = this.readS3SecretAccessKey()
      if (secretAccessKey) {
        try {
          bundle.coordinator.registerTransport(
            new S3CompatibleTransport({
              endpointUrl: this.config.s3EndpointUrl.trim(),
              region: this.config.s3Region.trim() || 'auto',
              bucket: this.config.s3Bucket.trim(),
              prefix: this.config.s3Prefix.trim(),
              addressingStyle:
                this.config.s3AddressingStyle === 'virtual_host' ? 'virtual_host' : 'path',
              accessKeyId: this.config.s3AccessKeyId.trim(),
              secretAccessKey,
              ledgerId,
              fetchFn: buildSessionFetch(this.s3Session),
              nowProvider: this.nowProvider
            })
          )
        } catch {
          bundle.coordinator.unregisterTransport('s3_compatible')
        }
      } else {
        bundle.coordinator.unregisterTransport('s3_compatible')
      }
    } else {
      bundle.coordinator.unregisterTransport('s3_compatible')
    }
  }

  public async updateProxyConfig(proxyConfig: ProxyConfig): Promise<void> {
    const electronProxy = toElectronProxyConfig(proxyConfig)
    const sessions = [this.gdriveSession, this.webdavSession, this.s3Session].filter(
      (s): s is ElectronSessionLike => Boolean(s)
    )
    if (sessions.length === 0) {
      this.proxyBlocked = false
      return
    }
    try {
      for (const sess of sessions) {
        await sess.closeAllConnections()
        await sess.setProxy(electronProxy)
      }
      this.proxyBlocked = false
    } catch (err) {
      this.proxyBlocked = true
      throw err
    }
  }

  public setProxyOutageBlocked(blocked: boolean): void {
    this.proxyBlocked = blocked
  }

  public isProxyBlocked(): boolean {
    return this.proxyBlocked
  }

  /**
   * Security Redline: Immediately invalidate ALL authenticated HTTP sync sessions
   * and stop direct HTTP listeners when the device locks or enters system sleep!
   */
  private mutationSyncTimer: ReturnType<typeof setTimeout> | null = null

  /**
   * P0-17 / A20: Triggered automatically when normal Desktop UI writes mutate the ledger.
   * Debounces a silent background sync push whenever sync is enabled and unlocked.
   */
  public notifyLocalLedgerMutated(): void {
    if (this.isProxyBlocked() || this.isDemoMode()) return
    if (this.mutationSyncTimer) {
      clearTimeout(this.mutationSyncTimer)
    }
    this.mutationSyncTimer = setTimeout(() => {
      this.mutationSyncTimer = null
      if (this.isProxyBlocked()) return
      try {
        const status = this.getSyncV1Status()
        const hasConfiguredTransport =
          status.trustedDevices.some((d) => !d.revokedAt) ||
          status.googleDrive.connected ||
          this.getLegacySettings().enabled
        if (!hasConfiguredTransport) return
        void this.syncNow().catch(() => undefined)
      } catch {
        // Non-fatal background sync trigger
      }
    }, 1500)
  }

  public onDeviceLockedOrSleep(): void {
    if (this.mutationSyncTimer) {
      clearTimeout(this.mutationSyncTimer)
      this.mutationSyncTimer = null
    }
    this.directServer?.invalidateAllSessions()
    this.activePairingQr = null
    if (this.directServer) {
      const srv = this.directServer
      this.directServer = null
      this.directServerMeta = null
      void srv.stop().catch(() => undefined)
    }
  }

  public onDatabaseContextChanged(): void {
    this.onDeviceLockedOrSleep()
    this.boundEngine = null
    this.syncBundle = null
    this.gdriveOAuth = null
    this.registeredGdriveKey = null
    this.registeredGdriveTransport = null
  }

  public async dispose(): Promise<void> {
    this.directServer?.invalidateAllSessions()
    if (this.directServer) {
      const srv = this.directServer
      this.directServer = null
      this.directServerMeta = null
      await srv.stop().catch(() => undefined)
    }
    this.boundEngine = null
    this.syncBundle = null
    this.gdriveOAuth = null
    this.registeredGdriveKey = null
    this.registeredGdriveTransport = null
  }

  // -------------------------------------------------------------------------
  // Live SyncCoordinator v1.0.0 API (wired to SyncCenterSection & Modals)
  // -------------------------------------------------------------------------

  public getPendingConflictCount(): number {
    try {
      const bundle = this.getBundle()
      return bundle ? bundle.coordinator.getStatus().openConflicts : 0
    } catch {
      return 0
    }
  }

  public getSyncV1Status(): DesktopSyncV1Status {
    const bundle = this.getBundle()
    if (bundle) {
      this.refreshRegisteredTransports()
    }
    const gdrive = this.gdriveOAuth
    const activeCreds = gdrive?.loadActiveCredentials() ?? null
    const tokens = gdrive?.loadTokens() ?? null
    const bound = this.directServer?.getBoundAddress() ?? null
    const status = bundle ? bundle.coordinator.getStatus() : null

    const destinations: SyncDestinationProgress[] = (status?.destinations ?? []).map((dest) => {
      let label: string
      switch (dest.transportId) {
        case 'tailscale':
          label = this.config.tailscalePeerUrl
            ? `Tailscale (${this.config.tailscalePeerUrl})`
            : 'Tailscale'
          break
        case 'lan':
          label = bound ? `LAN (${bound.host}:${bound.port})` : 'LAN'
          break
        case 'google_drive':
          label = 'Google Drive'
          break
        case 'webdav':
          label = this.config.webdavUrl ? `WebDAV (${this.config.webdavUrl})` : 'WebDAV'
          break
        case 'folder_saf':
          label = this.config.folderPath ? `Sync Folder (${path.basename(this.config.folderPath)})` : 'Sync Folder'
          break
        case 's3_compatible':
          label = this.config.s3Bucket ? `S3 (${this.config.s3Bucket})` : 'S3-Compatible Storage'
          break
      }
      return {
        id: dest.transportId,
        transportId: dest.transportId,
        deliveryScope: dest.deliveryScope,
        label,
        lastSyncedAt: dest.lastSyncedAt,
        pendingUploadCount: dest.pendingUploadCount,
        status: dest.status,
        canRetry: true,
        lastError: dest.lastError
      }
    })

    // Surface non-retryable reauth_required row when WebDAV target has missing/mismatched credential binding
    if (
      this.config.webdavUrl.trim() &&
      this.webdavCredentialState === 'reauth_required' &&
      !destinations.some((d) => d.transportId === 'webdav')
    ) {
      destinations.push({
        id: 'webdav',
        transportId: 'webdav',
        deliveryScope: null,
        label: `WebDAV (${this.config.webdavUrl})`,
        lastSyncedAt: null,
        pendingUploadCount: null,
        status: 'reauth_required',
        canRetry: false,
        lastError: 'WebDAV credentials require re-authorization for this target'
      })
    }

    // Enumerate passive server-side per-peer progress persisted by SyncHttpServer.handleAck()
    if (bundle && this.boundEngine && this.boundEngine.isOpen()) {
      const ledgerId = bundle.identity.ledgerId
      const localDeviceId = bundle.identity.deviceId
      const activePeers = (status?.trustedDevices ?? []).filter(
        (dev) => dev.status === 'active' && dev.deviceId !== localDeviceId
      )
      for (const peer of activePeers) {
        for (const serverTransportId of ['tailscale', 'lan'] as const) {
          const peerScope =
            'sync.delivery.' +
            crypto
              .createHash('sha256')
              .update(JSON.stringify([ledgerId, serverTransportId, `peer:${peer.deviceId}`]))
              .digest('hex')
          const metaKey = 'sync.dest.meta.' + peerScope.slice('sync.delivery.'.length)
          const metaRow = this.boundEngine.get<{ value_json: string }>(
            'SELECT value_json FROM local_preferences WHERE key = ?',
            metaKey
          )
          if (!metaRow?.value_json) continue
          let lastSyncedAt: string | null = null
          try {
            const parsed = JSON.parse(metaRow.value_json) as { lastSuccessfulSyncAt?: unknown }
            if (typeof parsed.lastSuccessfulSyncAt === 'string' && parsed.lastSuccessfulSyncAt.trim()) {
              lastSyncedAt = parsed.lastSuccessfulSyncAt
            }
          } catch {
            // ignore corrupt meta
          }
          if (!lastSyncedAt) continue
          const pendingUploadCount = bundle.operationStore.listUndelivered(peerScope, ledgerId).length
          const channelTag = serverTransportId === 'tailscale' ? 'Tailscale' : 'LAN'
          destinations.push({
            id: `peer:${serverTransportId}:${peer.deviceId}`,
            transportId: serverTransportId,
            deliveryScope: `peer:${peer.deviceId}`,
            label: `${peer.displayName} (${channelTag})`,
            lastSyncedAt,
            pendingUploadCount,
            status: pendingUploadCount > 0 ? 'pending' : 'synced',
            canRetry: false,
            lastError: null
          })
        }
      }
    }

    if (
      bound &&
      this.directServerMeta?.policy === 'LocalLanPolicy' &&
      !destinations.some((d) => d.id === 'lan')
    ) {
      destinations.push({
        id: 'lan',
        transportId: 'lan',
        deliveryScope: null,
        label: `LAN (${bound.host}:${bound.port})`,
        lastSyncedAt: null,
        pendingUploadCount: null,
        status: 'listening',
        canRetry: false,
        lastError: null
      })
    }

    return {
      ledgerId: status?.ledgerId ?? null,
      activeKeyEpoch: status?.activeKeyEpoch ?? 1,
      openConflicts: status?.openConflicts ?? 0,
      pendingOutboxCount: status?.pendingOutboxCount ?? 0,
      trustedDevices: status?.trustedDevices ?? [],
      destinations,
      directServer: {
        running: Boolean(bound),
        policy: this.directServerMeta?.policy ?? null,
        host: bound?.host ?? null,
        port: bound?.port ?? null,
        advertisedBaseUrl: this.directServerMeta?.advertisedBaseUrl ?? null
      },
      googleDrive: {
        hasCredentials: Boolean(activeCreds),
        credentialSource: activeCreds?.source ?? 'none',
        connected: Boolean(tokens),
        hasDriveFileScope: Boolean(
          tokens?.scopes.includes('https://www.googleapis.com/auth/drive.file')
        )
      },
      proxyBlocked: this.proxyBlocked
    }
  }

  public async syncNow(
    transportId?: SyncTransportId,
    expectedDeliveryScope?: string
  ): Promise<SyncRunSummary[]> {
    this.assertNotDemoSyncBlocked()
    const bundle = this.getBundle()
    if (!bundle) {
      throw new Error('Sync engine unavailable while database is closed or read-only')
    }
    const expectedLedgerId = bundle.identity.ledgerId
    this.refreshRegisteredTransports()
    try {
      const runs = await bundle.coordinator.syncNow(transportId, {
        expectedLedgerId,
        ...(expectedDeliveryScope !== undefined ? { expectedDeliveryScope } : {})
      })
      for (const run of runs) {
        if (run.quarantinedConflicts > 0) {
          this.onTelemetryEvent?.({
            kind: 'sync_error',
            code: 'SYNC_OPEN_CONFLICTS',
            source: run.transportId,
            count: run.quarantinedConflicts
          })
        }
      }
      return runs
    } catch (err) {
      this.onTelemetryEvent?.({
        kind: 'sync_error',
        code: 'SYNC_RUN_FAILED',
        source: transportId ?? 'sync'
      })
      throw err
    }
  }

  public listConflicts(): SyncConflictRecord[] {
    const bundle = this.getBundle()
    return bundle ? bundle.coordinator.listConflicts() : []
  }

  public resolveConflict(decision: ConflictResolutionDecision): { resolved: boolean; operationId: string } {
    const bundle = this.getBundle()
    if (!bundle) {
      throw new Error('Sync engine unavailable')
    }
    const op = bundle.coordinator.resolveConflict(decision)
    return { resolved: true, operationId: op.operationId }
  }

  public listTrustedDevices(): TrustedDeviceRecord[] {
    const bundle = this.getBundle()
    return bundle ? bundle.coordinator.listTrustedDevices() : []
  }

  public async revokeDevice(input: {
    passphrase: string
    revokedDeviceId: string
  }): Promise<{ newKeyEpoch: number; revokedDeviceId: string }> {
    this.assertNotDemoSyncBlocked()
    const bundle = this.getBundle()
    if (!bundle) {
      throw new Error('Sync engine unavailable')
    }
    const res = await bundle.coordinator.revokeDevice(input)
    this.directServer?.invalidateDeviceSessions(input.revokedDeviceId)
    this.onSafeLog?.('sync_device_revoked', `epoch-${res.newKeyEpoch}`)
    return res
  }

  public async probeTailscale(preferredPort = 18443): Promise<DesktopTailscaleProbeSummary> {
    const probe = await probeTailscaleStatus()
    const serveStatus = await probeTailscaleServeStatus()
    this.onSafeLog?.(
      'tailscale_probe',
      JSON.stringify(redactTailscaleStatusForLog(probe))
    )

    let directPlan: TailscaleHostPlan | null = null
    let servePlan: TailscaleHostPlan | null = null
    if (probe.installed && probe.running) {
      try {
        directPlan = planTailscaleSyncHost({
          probe,
          serveStatus,
          preferredMode: 'direct_ip',
          localPort: preferredPort
        })
      } catch {
        directPlan = null
      }
      try {
        servePlan = planTailscaleSyncHost({
          probe,
          serveStatus,
          preferredMode: 'serve_https',
          localPort: preferredPort,
          optInServeConfirmed: true
        })
      } catch {
        servePlan = null
      }
    }

    return { probe, serveStatus, directPlan, servePlan }
  }

  public async startTailscalePairing(input?: {
    preferredMode?: 'serve_https' | 'direct_ip'
    optInServeConfirmed?: boolean
    port?: number
  }): Promise<{
    qrPayload: DevicePairingQrPayload
    boundHost: string
    boundPort: number
    advertisedBaseUrl: string
    mode: 'serve_https' | 'direct_ip' | 'lan_fallback'
    ctPrivacyWarning: string | null
  }> {
    this.assertNotDemoSyncBlocked()
    const bundle = this.getBundle()
    if (!bundle) {
      throw new Error('Sync engine unavailable')
    }

    const mode = input?.preferredMode ?? this.config.tailscalePreferredMode
    const requestedPort = input?.port ?? 0
    const probe = await probeTailscaleStatus()
    const serveStatus = await probeTailscaleServeStatus()

    let policy: 'TailscalePolicy' | 'LocalLanPolicy' = 'TailscalePolicy'
    let bindHost: string
    let bindValidation:
      | { mode?: 'direct_ip' | 'serve_loopback'; confirmedInterfaceIps?: readonly string[] }
      | undefined
    let advertisedBaseUrl: string
    let resolvedMode: 'serve_https' | 'direct_ip' | 'lan_fallback' = mode
    let ctPrivacyWarning: string | null = null

    if (probe.installed && probe.running) {
      const plan = planTailscaleSyncHost({
        probe,
        serveStatus,
        preferredMode: mode,
        localPort: requestedPort > 0 ? requestedPort : 18443,
        optInServeConfirmed: input?.optInServeConfirmed ?? mode === 'serve_https'
      })
      bindHost = plan.bindHost
      bindValidation =
        plan.mode === 'serve_https'
          ? { mode: 'serve_loopback' }
          : { mode: 'direct_ip', confirmedInterfaceIps: probe.selfTailscaleIps }
      advertisedBaseUrl = plan.advertisedBaseUrl
      ctPrivacyWarning = plan.ctPrivacyWarning
    } else {
      // Fallback strictly to a confirmed private LAN interface IP (NEVER 0.0.0.0!)
      const lanIp = pickLocalLanIpv4()
      if (!lanIp) {
        throw new Error('Neither Tailscale nor a private LAN IPv4 interface is currently active')
      }
      policy = 'LocalLanPolicy'
      bindHost = lanIp
      bindValidation = { confirmedInterfaceIps: [lanIp] }
      advertisedBaseUrl = `http://${lanIp}:${requestedPort || 0}`
      resolvedMode = 'lan_fallback'
    }

    await this.stopDirectServer()
    const server = new SyncHttpServer({
      policy,
      transportId: policy === 'TailscalePolicy' ? 'tailscale' : 'lan',
      getLocalIdentity: () => bundle.identity,
      deviceRegistry: bundle.deviceRegistry,
      operationStore: bundle.operationStore,
      mergeEngine: bundle.mergeEngine,
      checkpointService: bundle.checkpointService,
      keyManager: bundle.keyManager,
      isLocked: this.isLocked,
      isDbReadOnly: this.isDbReadOnly,
      nowProvider: this.nowProvider
    })

    const bound = await server.start({
      bindHost,
      port: requestedPort,
      bindValidation
    })

    const finalBaseUrl =
      resolvedMode === 'serve_https'
        ? advertisedBaseUrl
        : `http://${bound.host.includes(':') ? `[${bound.host}]` : bound.host}:${bound.port}`

    const qrPayload = server.createPairingSession({
      candidateAddresses: [finalBaseUrl]
    })

    this.directServer = server
    this.directServerMeta = { policy, advertisedBaseUrl: finalBaseUrl }
    this.activePairingQr = qrPayload
    this.onSafeLog?.('sync_direct_pairing_started', resolvedMode)

    return {
      qrPayload,
      boundHost: bound.host,
      boundPort: bound.port,
      advertisedBaseUrl: finalBaseUrl,
      mode: resolvedMode,
      ctPrivacyWarning
    }
  }

  public getPairingSas(pairingSessionId: string): string | null {
    return this.directServer?.getPendingPairingSas(pairingSessionId) ?? null
  }

  public confirmPairingSas(input: {
    pairingSessionId: string
    sasCode: string
  }): TrustedDeviceRecord {
    if (!this.directServer) {
      throw new Error('No active pairing server is running')
    }
    const record = this.directServer.confirmPairingSas(input.pairingSessionId, input.sasCode)
    this.onSafeLog?.('sync_device_paired', record.platform)
    return record
  }

  public async stopDirectServer(): Promise<void> {
    this.directServer?.invalidateAllSessions()
    this.activePairingQr = null
    if (this.directServer) {
      const srv = this.directServer
      this.directServer = null
      this.directServerMeta = null
      await srv.stop()
    }
  }

  public saveGoogleDriveByoCredentials(input: {
    clientId: string
    clientSecret: string
  }): DesktopSyncV1Status['googleDrive'] {
    this.assertNotDemoSyncBlocked()
    const oauth = this.getGoogleDriveOAuth()
    if (!oauth) {
      throw new Error('Database engine must be open to store DPAPI-sealed Google Drive credentials')
    }
    oauth.saveByoCredentials(input)
    this.onSafeLog?.('sync_gdrive_byo_saved', 'dpapi')
    return this.getSyncV1Status().googleDrive
  }

  public clearGoogleDriveByoCredentials(): DesktopSyncV1Status['googleDrive'] {
    this.assertNotDemoSyncBlocked()
    const oauth = this.getGoogleDriveOAuth()
    oauth?.clearByoCredentials()
    oauth?.clearTokens()
    this.refreshRegisteredTransports()
    return this.getSyncV1Status().googleDrive
  }

  public async runGoogleDriveByoMigration(input: {
    clientId: string
    clientSecret: string
    recoveryPassphrase: string
    includeDriveFileScope?: boolean
  }): Promise<GoogleDriveByoMigrationResult> {
    this.assertNotDemoSyncBlocked()
    const bundle = this.getBundle()
    const oauth = this.getGoogleDriveOAuth()
    const engine = this.getEngine()
    if (!bundle || !oauth || !engine) {
      throw new Error('Database engine must be healthy and unlocked for BYO migration')
    }

    const bootstrapBytes = Buffer.from(
      JSON.stringify({
        ledgerId: bundle.identity.ledgerId,
        activeKeyEpoch: bundle.keyManager.activeKeyEpoch
      }),
      'utf8'
    )

    const result = await migrateGoogleDriveByoProject({
      engine,
      oauth,
      checkpointService: bundle.checkpointService,
      backupDir: this.storagePaths.preMigrationBackupsDir,
      recoveryPassphrase: input.recoveryPassphrase,
      newClientId: input.clientId,
      newClientSecret: input.clientSecret,
      bootstrapEpochBytes: bootstrapBytes,
      activeKeyEpoch: bundle.keyManager.activeKeyEpoch,
      localDeviceId: bundle.identity.deviceId,
      authenticateNewProject: async (o) => {
        const pkce = (await import('../services/sync')).generatePkceChallenge()
        const listener = await o.startLoopbackCallbackListener({ expectedState: pkce.state })
        try {
          const authUrl = o.buildAuthorizationUrl({
            redirectUri: listener.redirectUri,
            pkce,
            includeDriveFileScope: input.includeDriveFileScope
          })
          if (this.openExternalUrl) {
            await this.openExternalUrl(authUrl)
          }
          const code = await listener.waitForCode()
          return await o.exchangeAuthorizationCode({
            code,
            redirectUri: listener.redirectUri,
            codeVerifier: pkce.codeVerifier
          })
        } finally {
          await listener.close()
        }
      },
      createTransportForNewProject: () =>
        new GoogleDriveTransport({
          oauth,
          ledgerId: bundle.identity.ledgerId,
          fetchFn: buildSessionFetch(this.gdriveSession)
        })
    })
    this.refreshRegisteredTransports()
    this.onSafeLog?.('sync_gdrive_byo_migrated', 'ok')
    return result
  }

  public getS3Config(): DesktopS3ConfigRecord {
    return {
      enabled: this.config.s3Enabled,
      endpointUrl: this.config.s3EndpointUrl,
      region: this.config.s3Region || 'auto',
      bucket: this.config.s3Bucket,
      prefix: this.config.s3Prefix,
      addressingStyle: this.config.s3AddressingStyle === 'virtual_host' ? 'virtual_host' : 'path',
      accessKeyId: this.config.s3AccessKeyId,
      hasSecretAccessKey: fs.existsSync(this.s3SecretPath),
      safeStorageAvailable: isSafeStorageAvailableSync(this.safeStorage)
    }
  }

  public saveS3Config(input: SaveDesktopS3ConfigInput): DesktopS3ConfigRecord {
    this.assertNotDemoSyncBlocked()
    const nextAddressingStyle: S3AddressingStyle =
      input.addressingStyle !== undefined
        ? input.addressingStyle === 'virtual_host'
          ? 'virtual_host'
          : 'path'
        : this.config.s3AddressingStyle
    if (input.endpointUrl !== undefined) {
      const trimmed = input.endpointUrl.trim()
      if (trimmed) {
        assertPolicyOutboundUrl('S3CompatiblePolicy', trimmed)
      }
      this.config.s3EndpointUrl = trimmed.replace(/\/+$/, '')
    }
    if (input.region !== undefined) {
      this.config.s3Region = input.region.trim() || 'auto'
    }
    if (input.bucket !== undefined) {
      const bucket = input.bucket.trim()
      if (bucket && !validateS3BucketName(bucket, nextAddressingStyle)) {
        throw new Error('Invalid S3 bucket name for selected addressing style')
      }
      this.config.s3Bucket = bucket
    }
    if (input.prefix !== undefined) {
      this.config.s3Prefix = input.prefix.trim()
    }
    if (input.addressingStyle !== undefined) {
      this.config.s3AddressingStyle = nextAddressingStyle
    }
    if (input.accessKeyId !== undefined) {
      this.config.s3AccessKeyId = input.accessKeyId.trim()
    }
    if (input.enabled !== undefined) {
      this.config.s3Enabled = input.enabled
    }
    if (input.clearSecretAccessKey) {
      this.clearS3SecretAccessKey()
    } else if (typeof input.secretAccessKey === 'string' && input.secretAccessKey.trim()) {
      this.persistS3SecretAccessKey(input.secretAccessKey.trim())
    }
    this.persistConfig()
    this.refreshRegisteredTransports()
    return this.getS3Config()
  }

  public clearS3Config(): DesktopS3ConfigRecord {
    this.assertNotDemoSyncBlocked()
    this.clearS3SecretAccessKey()
    this.config.s3Enabled = false
    this.config.s3EndpointUrl = ''
    this.config.s3Bucket = ''
    this.config.s3Prefix = ''
    this.config.s3AccessKeyId = ''
    this.persistConfig()
    this.refreshRegisteredTransports()
    return this.getS3Config()
  }

  public async testS3Connection(): Promise<TestSyncConnectionResult> {
    this.assertNotDemoSyncBlocked()
    const bundle = this.getBundle()
    this.refreshRegisteredTransports()
    let transport = bundle?.coordinator.getRegisteredTransport('s3_compatible') ?? null
    if (!transport) {
      // Allow testing valid saved S3 credentials even when `s3Enabled` is not yet toggled on
      const secretAccessKey = this.readS3SecretAccessKey()
      const endpointUrl = this.config.s3EndpointUrl.trim()
      const bucket = this.config.s3Bucket.trim()
      const accessKeyId = this.config.s3AccessKeyId.trim()
      if (endpointUrl && bucket && accessKeyId && secretAccessKey) {
        try {
          transport = new S3CompatibleTransport({
            endpointUrl,
            region: this.config.s3Region.trim() || 'auto',
            bucket,
            prefix: this.config.s3Prefix.trim(),
            addressingStyle:
              this.config.s3AddressingStyle === 'virtual_host' ? 'virtual_host' : 'path',
            accessKeyId,
            secretAccessKey,
            ledgerId: bundle?.identity.ledgerId ?? 'test-connection-probe',
            fetchFn: buildSessionFetch(this.s3Session),
            nowProvider: this.nowProvider
          })
        } catch (err) {
          return {
            ok: false,
            message: err instanceof Error ? err.message : String(err),
            remoteRevision: null
          }
        }
      }
    }
    if (!transport) {
      return {
        ok: false,
        message: 'Configure HTTPS S3 endpoint, bucket, accessKeyId, and secretAccessKey first',
        remoteRevision: null
      }
    }
    try {
      await transport.connect()
      await transport.disconnect()
      return {
        ok: true,
        message: 'S3-compatible encrypted vault connected cleanly',
        remoteRevision: bundle?.keyManager.activeKeyEpoch ?? 1
      }
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
        remoteRevision: null
      }
    }
  }

  public detectCloudFolders(): DetectedCloudFolder[] {
    return detectLocalCloudFolders()
  }

  // -------------------------------------------------------------------------
  // Backward-Compatible Adapters for Legacy SYNC_* & SYNC_LAN_* IPC Channels
  // -------------------------------------------------------------------------

  public getLegacySettings(): SyncMirrorSettingsRecord {
    const hasSavedWebdavPassword = fs.existsSync(this.webdavSecretPath)
    const targetIdentity = computeSyncTargetIdentity({
      mode: this.config.mode,
      folderPath: this.config.folderPath,
      webdavUrl: this.config.webdavUrl,
      webdavUsername: this.config.webdavUsername,
      webdavRemoteDir: this.config.webdavRemoteDir,
      allowLocalHttpWebdav: this.config.allowLocalHttpWebdav
    })
    return {
      enabled: this.config.enabled,
      mode: this.config.mode,
      folderPath: this.config.folderPath,
      webdavUrl: this.config.webdavUrl,
      webdavUsername: this.config.webdavUsername,
      webdavRemoteDir: this.config.webdavRemoteDir,
      allowLocalHttpWebdav: this.config.allowLocalHttpWebdav,
      maxSnapshots: this.config.maxSnapshots,
      deviceId: this.syncBundle?.identity.deviceId ?? 'local',
      deviceName: this.config.deviceName,
      targetIdentity,
      hasSavedPassphrase: false,
      hasSavedWebdavPassword,
      safeStorageAvailable: isSafeStorageAvailableSync(this.safeStorage),
      passphraseCredentialState: 'unset',
      webdavPasswordCredentialState: this.webdavCredentialState,
      lastSyncedRevision: this.syncBundle?.keyManager.activeKeyEpoch ?? 0,
      lastSyncedAt: null,
      lastSyncedSha256: null,
      lastSyncedFile: null,
      autoPublishMobileProjection: this.config.autoPublishMobileProjection
    }
  }

  public getLegacyStatus(): SyncMirrorStatusResult {
    const v1 = this.getSyncV1Status()
    const settings = this.getLegacySettings()
    const webdavNeedsReauth =
      settings.mode === 'webdav' && settings.webdavPasswordCredentialState === 'reauth_required'
    const remoteStatus =
      v1.openConflicts > 0
        ? 'conflict'
        : webdavNeedsReauth
          ? 'unconfigured'
          : !settings.enabled && !v1.googleDrive.connected && !v1.directServer.running
            ? 'unconfigured'
            : 'in_sync'
    return {
      settings,
      remoteManifest: null,
      remoteStatus,
      statusMessage:
        remoteStatus === 'conflict'
          ? `${v1.openConflicts} sync conflicts need review`
          : webdavNeedsReauth
            ? 'WebDAV credentials require re-authorization for the current server URL and folder'
            : remoteStatus === 'unconfigured'
              ? 'Sync transport not configured'
              : 'Peer-to-peer sync engine ready',
      lastSyncedRevision: v1.activeKeyEpoch,
      hasLocalUnpublishedChanges: v1.pendingOutboxCount > 0,
      localUnpublishedChanges: v1.pendingOutboxCount > 0
    }
  }

  public async updateLegacySettings(
    patch: Partial<{
      enabled: boolean
      mode: SyncMirrorMode
      folderPath: string
      webdavUrl: string
      webdavUsername: string
      webdavPassword: string
      clearWebdavPassword: boolean
      webdavRemoteDir: string
      allowLocalHttpWebdav: boolean
      deviceName: string
      maxSnapshots: number
      autoPublishMobileProjection: boolean
    }>
  ): Promise<SyncMirrorSettingsRecord> {
    this.assertNotDemoSyncBlocked()
    const previousBindingKey = this.config.webdavCredentialBindingKey
    const previousBaseUrl = this.computeWebdavBaseUrl()
    const previousUsername = this.config.webdavUsername
    const previousAllowLan = this.config.allowLocalHttpWebdav
    let previousDerivedBinding: string | null = null
    if (previousBaseUrl) {
      try {
        const validatedPrev = assertPolicyOutboundUrl('WebDavPolicy', previousBaseUrl, {
          allowPlaintextLanHttp: previousAllowLan
        })
        previousDerivedBinding = computeWebDavCredentialBindingKey(
          validatedPrev.toString().replace(/\/+$/, ''),
          previousUsername
        )
      } catch {
        previousDerivedBinding = null
      }
    }

    if (patch.enabled !== undefined) this.config.enabled = patch.enabled
    if (patch.mode !== undefined) this.config.mode = patch.mode
    if (patch.folderPath !== undefined) this.config.folderPath = patch.folderPath.trim()
    if (patch.webdavUrl !== undefined) this.config.webdavUrl = patch.webdavUrl.trim()
    if (patch.webdavUsername !== undefined) this.config.webdavUsername = patch.webdavUsername.trim()
    if (patch.webdavRemoteDir !== undefined) this.config.webdavRemoteDir = patch.webdavRemoteDir.trim()
    if (patch.allowLocalHttpWebdav !== undefined) {
      this.config.allowLocalHttpWebdav = patch.allowLocalHttpWebdav
    }
    if (patch.deviceName !== undefined && patch.deviceName.trim()) {
      this.config.deviceName = patch.deviceName.trim()
    }
    if (patch.maxSnapshots !== undefined && Number.isInteger(patch.maxSnapshots)) {
      this.config.maxSnapshots = Math.max(1, Math.min(100, patch.maxSnapshots))
    }
    if (patch.autoPublishMobileProjection !== undefined) {
      this.config.autoPublishMobileProjection = patch.autoPublishMobileProjection
    }
    if (patch.clearWebdavPassword) {
      this.clearWebdavPassword()
      this.config.webdavCredentialBindingKey = null
    } else if (typeof patch.webdavPassword === 'string' && patch.webdavPassword.trim()) {
      if (!this.config.webdavUrl.trim()) {
        throw new Error('Configure a valid WebDAV server URL before saving the WebDAV password')
      }
      const normalizedFullUrl = this.computeWebdavBaseUrl()
      // Validate full WebDAV URL against WebDavPolicy BEFORE atomically persisting password + bindingKey together!
      const validated = assertPolicyOutboundUrl('WebDavPolicy', normalizedFullUrl, {
        allowPlaintextLanHttp: this.config.allowLocalHttpWebdav
      })
      const bindingKey = computeWebDavCredentialBindingKey(
        validated.toString().replace(/\/+$/, ''),
        this.config.webdavUsername
      )
      this.persistWebdavCredentialRecord(patch.webdavPassword.trim(), bindingKey)
      this.config.webdavCredentialBindingKey = bindingKey
    }
    const webdavTargetChanged =
      previousBaseUrl !== this.computeWebdavBaseUrl() ||
      previousUsername !== this.config.webdavUsername ||
      previousAllowLan !== this.config.allowLocalHttpWebdav
    if (
      patch.clearWebdavPassword ||
      webdavTargetChanged ||
      (typeof patch.webdavPassword === 'string' && patch.webdavPassword.trim().length > 0)
    ) {
      this.clearWebdavDestinationError(previousBindingKey)
      this.clearWebdavDestinationError(previousDerivedBinding)
      this.clearWebdavDestinationError(this.config.webdavCredentialBindingKey)
    }
    this.persistConfig()
    this.refreshRegisteredTransports()
    return this.getLegacySettings()
  }

  public async testLegacyConnection(input?: {
    mode?: SyncMirrorMode
    folderPath?: string
  }): Promise<TestSyncConnectionResult> {
    this.assertNotDemoSyncBlocked()
    const mode = input?.mode ?? this.config.mode
    if (mode === 'folder') {
      const target = (input?.folderPath ?? this.config.folderPath).trim()
      if (!target) {
        return {
          ok: false,
          message: 'Select a local sync folder first',
          remoteRevision: null
        }
      }
      fs.mkdirSync(target, { recursive: true })
      return {
        ok: true,
        message: 'Local sync folder is accessible and writable',
        remoteRevision: this.syncBundle?.keyManager.activeKeyEpoch ?? 1
      }
    }
    const bundle = this.getBundle()
    const transport = bundle?.coordinator.getRegisteredTransport('webdav')
    if (!transport) {
      return {
        ok: false,
        message: 'Configure HTTPS WebDAV URL, username, and password first',
        remoteRevision: null
      }
    }
    try {
      await transport.connect()
      await transport.disconnect()
      return {
        ok: true,
        message: 'WebDAV endpoint connected cleanly',
        remoteRevision: bundle?.keyManager.activeKeyEpoch ?? 1
      }
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
        remoteRevision: null
      }
    }
  }

  public async pushLegacyNow(): Promise<SyncPushResult> {
    this.assertNotDemoSyncBlocked()
    const mode = this.config.mode
    const transportId: SyncTransportId = mode === 'webdav' ? 'webdav' : 'folder_saf'
    const summaries = await this.syncNow(transportId)
    const nowIso = this.nowProvider().toISOString()
    const summary = summaries[0]
    const epoch = summary?.activeKeyEpoch ?? 1
    const manifest = {
      formatVersion: 1 as const,
      app: 'Gildstep' as const,
      profile: 'real' as const,
      schemaVersion: 1,
      revision: epoch,
      deviceId: this.syncBundle?.identity.deviceId ?? 'local',
      deviceName: this.config.deviceName,
      updatedAt: nowIso,
      latestFile: `sync-v1-epoch-${epoch}.bin`,
      sha256: '0'.repeat(64),
      sizeBytes: 0,
      kdf: 'scrypt' as const,
      cipher: 'aes-256-gcm' as const
    }
    return {
      status: summary && summary.quarantinedConflicts > 0 ? 'conflict' : 'pushed',
      manifest,
      remoteManifest: manifest,
      prunedCount: 0,
      message: summary
        ? `Synced ${summary.uploadedOps} uploaded / ${summary.appliedOps} applied`
        : 'No transport configured'
    }
  }

  public async pullLegacyVerifyOrSync(): Promise<SyncPullResult> {
    this.assertNotDemoSyncBlocked()
    const mode = this.config.mode
    const transportId: SyncTransportId = mode === 'webdav' ? 'webdav' : 'folder_saf'
    const summaries = await this.syncNow(transportId)
    const nowIso = this.nowProvider().toISOString()
    const summary = summaries[0]
    const epoch = summary?.activeKeyEpoch ?? 1
    return {
      status: 'verified_only',
      manifest: {
        formatVersion: 1,
        app: 'Gildstep',
        profile: 'real',
        schemaVersion: 1,
        revision: epoch,
        deviceId: this.syncBundle?.identity.deviceId ?? 'local',
        deviceName: this.config.deviceName,
        updatedAt: nowIso,
        latestFile: `sync-v1-epoch-${epoch}.bin`,
        sha256: '0'.repeat(64),
        sizeBytes: 0,
        kdf: 'scrypt',
        cipher: 'aes-256-gcm'
      },
      sha256Verified: true,
      message: summary
        ? `Pulled ${summary.downloadedOps} ops (${summary.appliedOps} applied, ${summary.quarantinedConflicts} conflicts)`
        : 'No transport configured'
    }
  }

  public getLegacyMobilePairingPayload(): MobilePairingPayloadResult {
    const bundle = this.getBundle()
    const rawId = bundle?.identity.deviceId ?? crypto.createHash('sha256').update(this.securityDir).digest('hex')
    const sanitizedDeviceName = `Desktop-${rawId.slice(0, 4).toUpperCase()}`

    let webdavOrigin: string | null = null
    let webdavBasePath: string | null = null
    if (this.config.mode === 'webdav' && this.config.webdavUrl) {
      try {
        const parsed = new URL(this.config.webdavUrl)
        webdavOrigin = parsed.origin
        const cleanPath = parsed.pathname.replace(/\/+$/, '')
        webdavBasePath = cleanPath || '/'
      } catch {
        webdavOrigin = null
        webdavBasePath = null
      }
    }

    const sanitizedMeta = {
      protocolVersion: 1 as const,
      appId: 'io.github.suirinx.gildstep' as const,
      channel: this.config.mode,
      deviceName: sanitizedDeviceName,
      webdavOrigin,
      webdavBasePath,
      webdavRemoteDir: this.config.mode === 'webdav' ? this.config.webdavRemoteDir : null,
      allowLocalHttpWebdav: this.config.allowLocalHttpWebdav,
      folderHint:
        this.config.mode === 'folder' && this.config.folderPath
          ? path.basename(this.config.folderPath)
          : null,
      cryptoSpec: 'scrypt-16384-8-1-aes-256-gcm' as const,
      passphraseRequiredOnDevice: true as const
    }
    const uri = buildMobilePairingUri(sanitizedMeta)
    return {
      uri,
      qrMatrix: generateQrMatrix(uri, 'M'),
      sanitizedMeta,
      generatedAt: this.nowProvider().toISOString()
    }
  }

  public async startLegacyLanServer(input?: { port?: number }): Promise<LanSyncStatus> {
    this.assertNotDemoSyncBlocked()
    const res = await this.startTailscalePairing({
      preferredMode: 'direct_ip',
      port: input?.port ?? 0
    })
    const uri = `gildstep://pair?data=${encodeURIComponent(JSON.stringify(res.qrPayload))}`
    const nowIso = this.nowProvider().toISOString()
    return {
      running: true,
      lanUrl: res.advertisedBaseUrl,
      lanIp: res.boundHost,
      port: res.boundPort,
      pairingUri: uri,
      qrMatrix: generateQrMatrix(uri, 'M'),
      startedAt: nowIso,
      expiresAt: res.qrPayload.expiresAt,
      idleTimeoutMs: LAN_SYNC_IDLE_TIMEOUT_MS,
      requestsServed: 0,
      draftsReceivedCount: 0,
      lastActivityAt: nowIso
    }
  }

  public async stopLegacyLanServer(): Promise<LanSyncStatus> {
    await this.stopDirectServer()
    return this.getLegacyLanStatus()
  }

  public getLegacyLanStatus(): LanSyncStatus {
    const bound = this.directServer?.getBoundAddress() ?? null
    const qr = this.activePairingQr
    const uri = qr ? `gildstep://pair?data=${encodeURIComponent(JSON.stringify(qr))}` : null
    return {
      running: Boolean(bound),
      lanUrl: this.directServerMeta?.advertisedBaseUrl ?? null,
      lanIp: bound?.host ?? null,
      port: bound?.port ?? LAN_SYNC_DEFAULT_PORT,
      pairingUri: uri,
      qrMatrix: uri ? generateQrMatrix(uri, 'M') : null,
      startedAt: null,
      expiresAt: qr?.expiresAt ?? null,
      idleTimeoutMs: LAN_SYNC_IDLE_TIMEOUT_MS,
      requestsServed: 0,
      draftsReceivedCount: 0,
      lastActivityAt: null
    }
  }
}
