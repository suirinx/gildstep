// Google Drive Desktop OAuth 2.0 PKCE + Loopback + DPAPI BYO Credentials & 5-Step Project Migration.
// Supports BOTH Client ID + Client Secret via build env OR BYO UI wizard sealed in DPAPI safeStorage.
// Zero hardcoded secrets in source code; zero plaintext secrets on disk.

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { SqliteEngine } from '../../db/engine'
import type { CheckpointService } from './CheckpointService'
import {
  createEphemeralSecretProtector,
  type LocalSecretProtector
} from './DeviceRegistry'
import { decodeGsbackupArchive, encodeGsbackupArchive } from './KeyManager'
import {
  createPolicyScopedFetch,
  type PolicyFetchFn
} from './NetworkPolicies'
import { SyncTransportError, sha256HexBytes } from './SyncTransport'

export const GDRIVE_SCOPE_APPDATA = 'https://www.googleapis.com/auth/drive.appdata' as const
export const GDRIVE_SCOPE_FILE = 'https://www.googleapis.com/auth/drive.file' as const

export const GDRIVE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth' as const
export const GDRIVE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token' as const

const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii')

export interface GoogleDriveOAuthCredentials {
  clientId: string
  clientSecret: string
  source: 'build_env' | 'byo'
}

export interface GoogleDriveOAuthTokens {
  accessToken: string
  refreshToken: string
  expiresAtMs: number
  scopes: string[]
}

export interface PkceChallengePair {
  codeVerifier: string
  codeChallenge: string
  codeChallengeMethod: 'S256'
  state: string
}

export interface SecretSlotStore {
  get(key: string): Uint8Array | null
  set(key: string, sealedBytes: Uint8Array): void
  delete(key: string): void
}

export function createInMemorySecretSlotStore(): SecretSlotStore {
  const map = new Map<string, Uint8Array>()
  return {
    get: (k) => map.get(k) ?? null,
    set: (k, v) => {
      map.set(k, Buffer.from(v))
    },
    delete: (k) => {
      map.delete(k)
    }
  }
}

export function createSqliteSecretSlotStore(engine: SqliteEngine): SecretSlotStore {
  return {
    get(key: string): Uint8Array | null {
      const row = engine.get<{ value_json: string }>(
        'SELECT value_json FROM local_preferences WHERE key = ?',
        key
      )
      if (!row) return null
      try {
        const parsed = JSON.parse(row.value_json) as { sealedBase64?: string }
        return parsed.sealedBase64 ? Buffer.from(parsed.sealedBase64, 'base64') : null
      } catch {
        return null
      }
    },
    set(key: string, sealedBytes: Uint8Array): void {
      engine.run(
        `INSERT INTO local_preferences (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        key,
        JSON.stringify({ sealedBase64: Buffer.from(sealedBytes).toString('base64') }),
        new Date().toISOString()
      )
    },
    delete(key: string): void {
      engine.run('DELETE FROM local_preferences WHERE key = ?', key)
    }
  }
}

function toBase64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function generatePkceChallenge(): PkceChallengePair {
  const codeVerifier = toBase64Url(crypto.randomBytes(32))
  const codeChallenge = toBase64Url(
    crypto.createHash('sha256').update(codeVerifier, 'ascii').digest()
  )
  const state = toBase64Url(crypto.randomBytes(24))
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: 'S256',
    state
  }
}

const SLOT_BYO_CREDS = 'gdrive.oauth.byo_credentials.sealed'
const SLOT_TOKENS = 'gdrive.oauth.tokens.sealed'

export interface GoogleDriveOAuthOptions {
  protector?: LocalSecretProtector
  secretStore?: SecretSlotStore
  env?: Readonly<Record<string, string | undefined>>
  fetchFn?: PolicyFetchFn
  nowProvider?: () => Date
}

export class GoogleDriveOAuth {
  private readonly protector: LocalSecretProtector
  private readonly secretStore: SecretSlotStore
  private readonly env: Readonly<Record<string, string | undefined>>
  private readonly fetchFn: PolicyFetchFn
  private readonly nowProvider: () => Date

  constructor(options?: GoogleDriveOAuthOptions) {
    this.protector = options?.protector ?? createEphemeralSecretProtector()
    this.secretStore = options?.secretStore ?? createInMemorySecretSlotStore()
    this.env = options?.env ?? process.env
    this.fetchFn = createPolicyScopedFetch('GoogleDrivePolicy', options?.fetchFn)
    this.nowProvider = options?.nowProvider ?? (() => new Date())
  }

  /**
   * Stores user-provided BYO Google Cloud OAuth `Client ID + Client Secret` encrypted via DPAPI.
   * Never writes plaintext credentials to disk.
   */
  public saveByoCredentials(input: { clientId: string; clientSecret: string }): void {
    const clientId = input.clientId.trim()
    const clientSecret = input.clientSecret.trim()
    if (!clientId || !clientSecret) {
      throw new SyncTransportError(
        'AUTH_REQUIRED',
        'Desktop Google Drive BYO OAuth requires BOTH Client ID and Client Secret',
        { retryable: false }
      )
    }
    const sealed = this.protector.protect(
      Buffer.from(JSON.stringify({ clientId, clientSecret }), 'utf8')
    )
    this.secretStore.set(SLOT_BYO_CREDS, sealed)
  }

  public clearByoCredentials(): void {
    this.secretStore.delete(SLOT_BYO_CREDS)
  }

  public loadActiveCredentials(): GoogleDriveOAuthCredentials | null {
    const sealedByo = this.secretStore.get(SLOT_BYO_CREDS)
    if (sealedByo) {
      const plain = Buffer.from(this.protector.unprotect(sealedByo)).toString('utf8')
      const parsed = JSON.parse(plain) as { clientId?: string; clientSecret?: string }
      if (parsed.clientId && parsed.clientSecret) {
        return {
          clientId: parsed.clientId,
          clientSecret: parsed.clientSecret,
          source: 'byo'
        }
      }
    }

    const envClientId = this.env.GDRIVE_OAUTH_CLIENT_ID_DESKTOP?.trim()
    const envClientSecret = this.env.GDRIVE_OAUTH_CLIENT_SECRET_DESKTOP?.trim()
    if (envClientId && envClientSecret) {
      return {
        clientId: envClientId,
        clientSecret: envClientSecret,
        source: 'build_env'
      }
    }
    return null
  }

  public saveTokens(tokens: GoogleDriveOAuthTokens): void {
    const sealed = this.protector.protect(Buffer.from(JSON.stringify(tokens), 'utf8'))
    this.secretStore.set(SLOT_TOKENS, sealed)
  }

  public loadTokens(): GoogleDriveOAuthTokens | null {
    const sealed = this.secretStore.get(SLOT_TOKENS)
    if (!sealed) return null
    const plain = Buffer.from(this.protector.unprotect(sealed)).toString('utf8')
    return JSON.parse(plain) as GoogleDriveOAuthTokens
  }

  public clearTokens(): void {
    this.secretStore.delete(SLOT_TOKENS)
  }

  public hasScope(requiredScope: string): boolean {
    const tokens = this.loadTokens()
    return Boolean(tokens?.scopes.includes(requiredScope))
  }

  /**
   * Builds Google OAuth 2.0 authorization URL using PKCE S256 and minimal requested scopes.
   */
  public buildAuthorizationUrl(input: {
    redirectUri: string
    pkce: PkceChallengePair
    includeDriveFileScope?: boolean
  }): string {
    const creds = this.loadActiveCredentials()
    if (!creds) {
      throw new SyncTransportError(
        'AUTH_REQUIRED',
        'Google Drive OAuth Client ID and Client Secret are not configured',
        { retryable: false }
      )
    }
    const scopes: string[] = [GDRIVE_SCOPE_APPDATA]
    if (input.includeDriveFileScope) {
      scopes.push(GDRIVE_SCOPE_FILE)
    }
    const url = new URL(GDRIVE_AUTH_ENDPOINT)
    url.searchParams.set('client_id', creds.clientId)
    url.searchParams.set('redirect_uri', input.redirectUri)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('scope', scopes.join(' '))
    url.searchParams.set('access_type', 'offline')
    url.searchParams.set('prompt', 'consent')
    url.searchParams.set('include_granted_scopes', 'true')
    url.searchParams.set('code_challenge', input.pkce.codeChallenge)
    url.searchParams.set('code_challenge_method', 'S256')
    url.searchParams.set('state', input.pkce.state)
    return url.toString()
  }

  /**
   * Starts an ephemeral loopback callback listener strictly on `127.0.0.1:0` (NEVER `0.0.0.0`)
   * for Desktop OAuth 2.0 PKCE code delivery.
   */
  public async startLoopbackCallbackListener(input: {
    expectedState: string
    timeoutMs?: number
  }): Promise<{
    redirectUri: string
    waitForCode: () => Promise<string>
    close: () => Promise<void>
  }> {
    let resolveCode!: (code: string) => void
    let rejectCode!: (err: Error) => void
    let settled = false

    const codePromise = new Promise<string>((resolve, reject) => {
      resolveCode = resolve
      rejectCode = reject
    })

    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
        if (reqUrl.pathname !== '/oauth/callback') {
          res.writeHead(404)
          res.end('Not Found')
          return
        }
        const error = reqUrl.searchParams.get('error')
        const state = reqUrl.searchParams.get('state')
        const code = reqUrl.searchParams.get('code')

        if (error) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<html><body><h3>Authorization cancelled.</h3></body></html>')
          if (!settled) {
            settled = true
            rejectCode(new SyncTransportError('AUTH_REVOKED', `OAuth error: ${error}`, { retryable: false }))
          }
          return
        }
        if (state !== input.expectedState || !code) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<html><body><h3>Invalid OAuth state.</h3></body></html>')
          if (!settled) {
            settled = true
            rejectCode(
              new SyncTransportError('AUTH_REQUIRED', 'OAuth CSRF state mismatch or missing code', {
                retryable: false
              })
            )
          }
          return
        }

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<html><body><h3>Gildstep connected. You may close this tab.</h3></body></html>')
        if (!settled) {
          settled = true
          resolveCode(code)
        }
      } catch (err) {
        if (!settled) {
          settled = true
          rejectCode(err instanceof Error ? err : new Error(String(err)))
        }
      }
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject)
        resolve()
      })
    })

    const addr = server.address() as AddressInfo
    const redirectUri = `http://127.0.0.1:${addr.port}/oauth/callback`
    const timeoutMs = input.timeoutMs ?? 120_000
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        rejectCode(new SyncTransportError('AUTH_REQUIRED', 'OAuth loopback callback timed out'))
      }
    }, timeoutMs)

    const close = async (): Promise<void> => {
      clearTimeout(timer)
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }

    return {
      redirectUri,
      waitForCode: async () => {
        try {
          return await codePromise
        } finally {
          await close()
        }
      },
      close
    }
  }

  /**
   * Exchanges authorization code for tokens, sending BOTH `client_id` AND `client_secret`
   * plus PKCE `code_verifier` to `https://oauth2.googleapis.com/token`.
   */
  public async exchangeAuthorizationCode(input: {
    code: string
    redirectUri: string
    codeVerifier: string
  }): Promise<GoogleDriveOAuthTokens> {
    const creds = this.loadActiveCredentials()
    if (!creds) {
      throw new SyncTransportError(
        'AUTH_REQUIRED',
        'Google Drive OAuth Client ID and Client Secret are required',
        { retryable: false }
      )
    }

    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code: input.code,
      redirect_uri: input.redirectUri,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      code_verifier: input.codeVerifier
    })

    const resp = await this.fetchFn(GDRIVE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString()
    })
    const json = (await resp.json()) as Record<string, unknown>
    if (!resp.ok || typeof json.access_token !== 'string') {
      throw new SyncTransportError(
        'AUTH_REQUIRED',
        `OAuth token exchange failed: ${String(json.error ?? resp.status)}`,
        { httpStatus: resp.status, retryable: false }
      )
    }

    const existing = this.loadTokens()
    const expiresInSec = Number(json.expires_in ?? 3600)
    const scopes =
      typeof json.scope === 'string'
        ? json.scope.split(/\s+/).filter(Boolean)
        : (existing?.scopes ?? [GDRIVE_SCOPE_APPDATA])

    const tokens: GoogleDriveOAuthTokens = {
      accessToken: json.access_token,
      refreshToken:
        typeof json.refresh_token === 'string'
          ? json.refresh_token
          : (existing?.refreshToken ?? ''),
      expiresAtMs: this.nowProvider().getTime() + expiresInSec * 1000,
      scopes
    }
    this.saveTokens(tokens)
    return tokens
  }

  /**
   * Refreshes access token sending BOTH `client_id` AND `client_secret`.
   */
  public async refreshAccessToken(): Promise<GoogleDriveOAuthTokens> {
    const creds = this.loadActiveCredentials()
    const existing = this.loadTokens()
    if (!creds || !existing?.refreshToken) {
      throw new SyncTransportError(
        'AUTH_REQUIRED',
        'Missing Google Drive OAuth credentials or refresh token',
        { retryable: false }
      )
    }

    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: existing.refreshToken,
      client_id: creds.clientId,
      client_secret: creds.clientSecret
    })

    const resp = await this.fetchFn(GDRIVE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString()
    })
    const json = (await resp.json()) as Record<string, unknown>
    if (!resp.ok || typeof json.access_token !== 'string') {
      const errCode = String(json.error ?? '')
      throw new SyncTransportError(
        errCode === 'invalid_grant' ? 'AUTH_REVOKED' : 'AUTH_REQUIRED',
        `OAuth token refresh failed: ${errCode || resp.status}`,
        { httpStatus: resp.status, retryable: false }
      )
    }

    const expiresInSec = Number(json.expires_in ?? 3600)
    const scopes =
      typeof json.scope === 'string' ? json.scope.split(/\s+/).filter(Boolean) : existing.scopes
    const updated: GoogleDriveOAuthTokens = {
      accessToken: json.access_token,
      refreshToken:
        typeof json.refresh_token === 'string' ? json.refresh_token : existing.refreshToken,
      expiresAtMs: this.nowProvider().getTime() + expiresInSec * 1000,
      scopes
    }
    this.saveTokens(updated)
    return updated
  }

  public async getValidAccessToken(forceRefresh = false): Promise<string> {
    const tokens = this.loadTokens()
    if (!tokens) {
      throw new SyncTransportError('AUTH_REQUIRED', 'Google Drive is not connected', {
        retryable: false
      })
    }
    const nowMs = this.nowProvider().getTime()
    if (forceRefresh || nowMs >= tokens.expiresAtMs - 60_000) {
      const refreshed = await this.refreshAccessToken()
      return refreshed.accessToken
    }
    return tokens.accessToken
  }
}

export interface GoogleDriveByoMigrationInput {
  engine: SqliteEngine
  oauth: GoogleDriveOAuth
  checkpointService: CheckpointService
  backupDir: string
  recoveryPassphrase: string
  newClientId: string
  newClientSecret: string
  bootstrapEpochBytes: Uint8Array
  activeKeyEpoch: number
  localDeviceId: string
  /** Executes interactive OAuth sign-in against the newly saved BYO credentials and returns tokens. */
  authenticateNewProject: (oauth: GoogleDriveOAuth) => Promise<GoogleDriveOAuthTokens>
  /** Creates a Drive transport bound to the newly authenticated BYO project. */
  createTransportForNewProject: () => {
    connect(): Promise<void>
    upload(
      objects: readonly {
        kind: 'bootstrap' | 'checkpoint'
        objectName: string
        keyEpoch: number
        packetSha256: string
        bytes: Uint8Array
      }[]
    ): Promise<Array<{ objectId: string; objectName: string; packetSha256: string }>>
    download(
      refs: readonly { kind: 'bootstrap' | 'checkpoint'; objectId: string }[]
    ): Promise<Array<{ bytes: Uint8Array }>>
  }
}

export interface GoogleDriveByoMigrationResult {
  completedSteps: readonly [
    'integrity_verified',
    'local_gsbackup_verified',
    'byo_credentials_and_oauth_updated',
    'new_project_appdata_initialized',
    'bootstrap_and_checkpoint_verified'
  ]
  preMigrationBackupPath: string
  preMigrationBackupSha256: string
  uploadedCheckpointId: string
  uploadedCheckpointObjectId: string
  uploadedBootstrapObjectId: string
}

/**
 * Implements the mandatory 5-Step BYO Google Cloud Project Migration (docs/sync-protocol-v1.md §8.2):
 * 1. Local DB integrity & FK check.
 * 2. Standalone verified encrypted `.gsbackup` export BEFORE touching sync config.
 * 3. Save DPAPI-sealed BYO Client ID + Client Secret and re-authenticate.
 * 4. Initialize fresh opaque hierarchy in new project's `appDataFolder` (NEVER treating empty space as remote wipe!).
 * 5. Upload `bootstrap/epoch-<current>.bin` + full-history compacted checkpoint and read-back verify SHA-256!
 */
export async function migrateGoogleDriveByoProject(
  input: GoogleDriveByoMigrationInput
): Promise<GoogleDriveByoMigrationResult> {
  // Step 1: Local DB integrity check
  const integrity = input.engine.pragmaIntegrityCheck()
  if (!integrity.ok) {
    throw new Error(`BYO migration aborted: PRAGMA integrity_check failed (${integrity.messages.join('; ')})`)
  }
  const fk = input.engine.pragmaForeignKeyCheck()
  if (!fk.ok) {
    throw new Error(`BYO migration aborted: PRAGMA foreign_key_check failed (${fk.violations.length} violations)`)
  }

  // Step 2: Standalone verified encrypted .gsbackup export before modifying any credentials
  fs.mkdirSync(input.backupDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const tmpSqlite = path.join(input.backupDir, `.tmp-byo-${stamp}-${crypto.randomBytes(4).toString('hex')}.sqlite`)
  const backupPath = path.join(input.backupDir, `gildstep-pre-byo-migration-${stamp}.gsbackup`)
  let sqliteBytes: Buffer
  try {
    input.engine.vacuumInto(tmpSqlite)
    sqliteBytes = fs.readFileSync(tmpSqlite)
  } finally {
    if (fs.existsSync(tmpSqlite)) fs.unlinkSync(tmpSqlite)
  }

  const encodedBackup = encodeGsbackupArchive(sqliteBytes, input.recoveryPassphrase, {
    compression: 'gzip'
  })
  fs.writeFileSync(backupPath, encodedBackup.frame)
  const backupReadBack = fs.readFileSync(backupPath)
  const decodedCheck = decodeGsbackupArchive(backupReadBack, input.recoveryPassphrase)
  if (!decodedCheck.plaintext.subarray(0, 16).equals(SQLITE_MAGIC)) {
    throw new Error('BYO migration aborted: pre-migration .gsbackup read-back failed')
  }
  const preMigrationBackupSha256 = sha256HexBytes(backupReadBack)

  // Step 3: Switch BYO credentials (sealed in DPAPI) & complete OAuth re-authentication
  input.oauth.saveByoCredentials({
    clientId: input.newClientId,
    clientSecret: input.newClientSecret
  })
  input.oauth.clearTokens()
  const newTokens = await input.authenticateNewProject(input.oauth)
  input.oauth.saveTokens(newTokens)

  // Step 4: Initialize fresh opaque hierarchy in new project's appDataFolder (NOT a remote wipe!)
  const transport = input.createTransportForNewProject()
  await transport.connect()

  // Step 5: Upload bootstrap/epoch-<current>.bin + full-history compacted checkpoint and read-back verify!
  const builtCp = input.checkpointService.buildFullHistoryCheckpoint({
    localDeviceId: input.localDeviceId
  })
  const bootstrapSha = sha256HexBytes(input.bootstrapEpochBytes)
  const receipts = await transport.upload([
    {
      kind: 'bootstrap',
      objectName: `epoch-${input.activeKeyEpoch}.bin`,
      keyEpoch: input.activeKeyEpoch,
      packetSha256: bootstrapSha,
      bytes: input.bootstrapEpochBytes
    },
    {
      kind: 'checkpoint',
      objectName: `${crypto.randomUUID()}.bin`,
      keyEpoch: builtCp.keyEpoch,
      packetSha256: builtCp.packetSha256,
      bytes: builtCp.packetBytes
    }
  ])

  const bootstrapReceipt = receipts[0]
  const cpReceipt = receipts[1]
  const readBack = await transport.download([
    { kind: 'bootstrap', objectId: bootstrapReceipt.objectId },
    { kind: 'checkpoint', objectId: cpReceipt.objectId }
  ])
  if (
    readBack.length !== 2 ||
    sha256HexBytes(readBack[0].bytes) !== bootstrapSha ||
    sha256HexBytes(readBack[1].bytes) !== builtCp.packetSha256
  ) {
    throw new SyncTransportError(
      'INTEGRITY_ERROR',
      'BYO migration read-back SHA-256 verification failed on new Google Drive project',
      { retryable: false }
    )
  }

  return {
    completedSteps: [
      'integrity_verified',
      'local_gsbackup_verified',
      'byo_credentials_and_oauth_updated',
      'new_project_appdata_initialized',
      'bootstrap_and_checkpoint_verified'
    ],
    preMigrationBackupPath: backupPath,
    preMigrationBackupSha256,
    uploadedCheckpointId: builtCp.checkpointId,
    uploadedCheckpointObjectId: cpReceipt.objectId,
    uploadedBootstrapObjectId: bootstrapReceipt.objectId
  }
}
