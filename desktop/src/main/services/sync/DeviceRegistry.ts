// Trusted Device Registry, Vault Key Ring persistence & Passphrase-Authorized Revocation Manager.
// Persists trusted_devices, vault_key_ring, and admin revocation public identity in SQLite.

import crypto from 'node:crypto'
import type { SqliteEngine } from '../../db/engine'
import { META_KEYS } from '../../db/schema'
import {
  KeyManager,
  KeyManagerError,
  computeActorIdFromEd25519Pub,
  deriveAdminRevocationKeyPair,
  generateDeviceIdentityKeys,
  issueDeviceRevocation,
  verifyAndUnwrapEpochBundle,
  type EpochRotationBundle,
  type RawDeviceIdentityKeys
} from './KeyManager'
import type { TrustedDeviceAuthInfo } from './OperationValidator'
import type { TrustedDeviceRecord } from './SyncContracts'

export interface LocalSecretProtector {
  readonly mechanism: 'dpapi' | 'android_keystore' | 'passphrase_scrypt' | 'x25519_ephemeral'
  protect(plain: Uint8Array): Uint8Array
  unprotect(sealed: Uint8Array): Uint8Array
}

/**
 * Default in-memory/test local key protector (uses process-ephemeral AES-256-GCM when Electron
 * safeStorage is not injected; Desktop main process injects Electron safeStorage DPAPI wrapper).
 */
export function createEphemeralSecretProtector(
  secretKey32?: Uint8Array
): LocalSecretProtector {
  const key = secretKey32 ? Buffer.from(secretKey32) : crypto.randomBytes(32)
  return {
    mechanism: 'dpapi',
    protect(plain: Uint8Array): Uint8Array {
      const iv = crypto.randomBytes(12)
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
      const ct = Buffer.concat([cipher.update(plain), cipher.final()])
      const tag = cipher.getAuthTag()
      return Buffer.concat([iv, ct, tag])
    },
    unprotect(sealed: Uint8Array): Uint8Array {
      const buf = Buffer.from(sealed)
      if (buf.length < 12 + 16) {
        throw new KeyManagerError('DECRYPT_FAILED', 'Sealed local secret truncated')
      }
      const iv = buf.subarray(0, 12)
      const tag = buf.subarray(buf.length - 16)
      const ct = buf.subarray(12, buf.length - 16)
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(ct), decipher.final()])
    }
  }
}

interface TrustedDeviceRow {
  device_id: string
  ledger_id: string
  display_name: string
  platform: TrustedDeviceRecord['platform']
  ed25519_public_key_b64: string
  x25519_public_key_b64: string
  current_actor_epoch: number
  min_key_epoch: number
  max_key_epoch: number
  status: 'active' | 'revoked'
  paired_at: string
  last_seen_at: string | null
  revoked_at: string | null
  revocation_op_id: string | null
  revocation_signature_b64: string | null
}

interface KeyRingRow {
  key_epoch: number
  ledger_id: string
  wrapped_master_key_b64: string
  wrap_mechanism: string
  key_fingerprint_sha256: string
  created_at: string
  rotated_by_actor_id: string | null
  is_active: number
}

export interface LocalDeviceIdentityState {
  ledgerId: string
  deviceId: string
  actorEpoch: number
  displayName: string
  platform: TrustedDeviceRecord['platform']
  keys: RawDeviceIdentityKeys
  activeKeyEpoch: number
  adminRevocationPublicKeyB64: string | null
  adminRevocationSaltB64: string | null
}

export class DeviceRegistry {
  private readonly engine: SqliteEngine
  private readonly protector: LocalSecretProtector
  private readonly nowProvider: () => Date

  constructor(
    engine: SqliteEngine,
    options?: {
      protector?: LocalSecretProtector
      nowProvider?: () => Date
    }
  ) {
    this.engine = engine
    this.protector = options?.protector ?? createEphemeralSecretProtector()
    this.nowProvider = options?.nowProvider ?? (() => new Date())
  }

  private getMeta(key: string): string | null {
    const row = this.engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      key
    )
    if (!row || row.value_json === undefined || row.value_json === null) return null
    try {
      const parsed = JSON.parse(row.value_json) as unknown
      return typeof parsed === 'string' ? parsed : String(parsed)
    } catch {
      return row.value_json
    }
  }

  private setMeta(key: string, value: string): void {
    const nowIso = this.nowProvider().toISOString()
    this.engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      key,
      JSON.stringify(value),
      nowIso
    )
  }

  public getLedgerId(): string {
    const existing = this.getMeta(META_KEYS.LEDGER_ID)
    if (existing && /^[a-f0-9]{64}$/.test(existing)) {
      return existing
    }
    const fresh = crypto.randomBytes(32).toString('hex')
    this.setMeta(META_KEYS.LEDGER_ID, fresh)
    return fresh
  }

  public initializeOrLoadLocalIdentity(options?: {
    displayName?: string
    platform?: TrustedDeviceRecord['platform']
    initialKeys?: RawDeviceIdentityKeys
    initialMasterKey?: Uint8Array
  }): { identity: LocalDeviceIdentityState; keyManager: KeyManager } {
    const nowIso = this.nowProvider().toISOString()
    const ledgerId = this.getLedgerId()
    const displayName = options?.displayName ?? 'Gildstep Desktop'
    const platform = options?.platform ?? 'windows'

    let edPrivB64 = this.getMeta('local_ed25519_priv_sealed_b64')
    let xPrivB64 = this.getMeta('local_x25519_priv_sealed_b64')
    let edPubB64 = this.getMeta('local_ed25519_pub_b64')
    let xPubB64 = this.getMeta('local_x25519_pub_b64')
    let deviceId = this.getMeta(META_KEYS.LOCAL_ACTOR_ID)

    let keys: RawDeviceIdentityKeys
    if (edPrivB64 && xPrivB64 && edPubB64 && xPubB64 && deviceId) {
      keys = {
        ed25519PrivateKeyRaw: Buffer.from(this.protector.unprotect(Buffer.from(edPrivB64, 'base64'))),
        ed25519PublicKeyRaw: Buffer.from(edPubB64, 'base64'),
        x25519PrivateKeyRaw: Buffer.from(this.protector.unprotect(Buffer.from(xPrivB64, 'base64'))),
        x25519PublicKeyRaw: Buffer.from(xPubB64, 'base64')
      }
    } else {
      if (options?.initialKeys) {
        keys = options.initialKeys
      } else {
        const gen = generateDeviceIdentityKeys()
        keys = {
          ed25519PrivateKeyRaw: gen.ed25519SeedRaw,
          ed25519PublicKeyRaw: gen.ed25519PublicKeyRaw,
          x25519PrivateKeyRaw: gen.x25519PrivateKeyRaw,
          x25519PublicKeyRaw: gen.x25519PublicKeyRaw
        }
      }
      deviceId = computeActorIdFromEd25519Pub(keys.ed25519PublicKeyRaw)
      edPubB64 = keys.ed25519PublicKeyRaw.toString('base64')
      xPubB64 = keys.x25519PublicKeyRaw.toString('base64')
      edPrivB64 = Buffer.from(this.protector.protect(keys.ed25519PrivateKeyRaw)).toString('base64')
      xPrivB64 = Buffer.from(this.protector.protect(keys.x25519PrivateKeyRaw)).toString('base64')
      this.engine.transaction(() => {
        this.setMeta(META_KEYS.LOCAL_ACTOR_ID, deviceId!)
        this.setMeta(META_KEYS.LOCAL_ACTOR_EPOCH, '1')
        this.setMeta('local_ed25519_pub_b64', edPubB64!)
        this.setMeta('local_x25519_pub_b64', xPubB64!)
        this.setMeta('local_ed25519_priv_sealed_b64', edPrivB64!)
        this.setMeta('local_x25519_priv_sealed_b64', xPrivB64!)
      })
    }

    const actorEpochRaw = Number.parseInt(this.getMeta(META_KEYS.LOCAL_ACTOR_EPOCH) ?? '1', 10)
    const actorEpoch = Number.isSafeInteger(actorEpochRaw) && actorEpochRaw >= 1 ? actorEpochRaw : 1

    // Ensure local device exists in trusted_devices
    const existingDevice = this.getTrustedDevice(deviceId)
    if (!existingDevice) {
      this.registerTrustedDevice({
        deviceId,
        ledgerId,
        displayName,
        platform,
        ed25519PublicKeyB64: edPubB64,
        x25519PublicKeyB64: xPubB64,
        currentActorEpoch: actorEpoch,
        minKeyEpoch: 1,
        maxKeyEpoch: 1,
        status: 'active',
        pairedAt: nowIso,
        lastSeenAt: nowIso,
        revokedAt: null,
        revocationOpId: null,
        revocationSignatureB64: null
      })
    }

    // Load or initialize vault_key_ring
    let ringRows = this.engine.all<KeyRingRow>(
      'SELECT * FROM vault_key_ring WHERE ledger_id = ? ORDER BY key_epoch ASC',
      ledgerId
    )
    if (ringRows.length === 0) {
      const initialMaster = options?.initialMasterKey
        ? Buffer.from(options.initialMasterKey)
        : crypto.randomBytes(32)
      this.storeMasterKeyEpoch({
        ledgerId,
        keyEpoch: 1,
        masterKey: initialMaster,
        rotatedByActorId: deviceId,
        setActive: true
      })
      ringRows = this.engine.all<KeyRingRow>(
        'SELECT * FROM vault_key_ring WHERE ledger_id = ? ORDER BY key_epoch ASC',
        ledgerId
      )
    }

    const activeRow = ringRows.find((r) => r.is_active === 1) ?? ringRows[ringRows.length - 1]
    const keyManager = new KeyManager(ledgerId)
    for (const row of ringRows) {
      const masterKey = Buffer.from(
        this.protector.unprotect(Buffer.from(row.wrapped_master_key_b64, 'base64'))
      )
      keyManager.setMasterKey(row.key_epoch, masterKey, row.key_epoch === activeRow.key_epoch)
    }

    return {
      identity: {
        ledgerId,
        deviceId,
        actorEpoch,
        displayName,
        platform,
        keys,
        activeKeyEpoch: activeRow.key_epoch,
        adminRevocationPublicKeyB64: this.getMeta(META_KEYS.ADMIN_REVOCATION_PUBLIC_KEY_B64),
        adminRevocationSaltB64: this.getMeta(META_KEYS.ADMIN_REVOCATION_SALT_B64)
      },
      keyManager
    }
  }

  public storeMasterKeyEpoch(input: {
    ledgerId: string
    keyEpoch: number
    masterKey: Uint8Array
    rotatedByActorId: string | null
    setActive: boolean
  }): void {
    const nowIso = this.nowProvider().toISOString()
    const sealedB64 = Buffer.from(this.protector.protect(input.masterKey)).toString('base64')
    const fingerprint = crypto.createHash('sha256').update(input.masterKey).digest('hex')
    this.engine.transaction(() => {
      if (input.setActive) {
        this.engine.run(
          'UPDATE vault_key_ring SET is_active = 0 WHERE ledger_id = ?',
          input.ledgerId
        )
      }
      this.engine.run(
        `INSERT INTO vault_key_ring (
          key_epoch, ledger_id, wrapped_master_key_b64, wrap_mechanism,
          key_fingerprint_sha256, created_at, rotated_by_actor_id, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(key_epoch) DO UPDATE SET
          wrapped_master_key_b64 = excluded.wrapped_master_key_b64,
          key_fingerprint_sha256 = excluded.key_fingerprint_sha256,
          is_active = excluded.is_active`,
        input.keyEpoch,
        input.ledgerId,
        sealedB64,
        this.protector.mechanism,
        fingerprint,
        nowIso,
        input.rotatedByActorId,
        input.setActive ? 1 : 0
      )
    })
  }

  /**
   * Configures or verifies the passphrase-derived AdminRevocationKey public identity on this vault.
   * NEVER persists the passphrase or private seed.
   */
  public configureRecoveryPassphraseAdminRoot(
    passphrase: string,
    explicitSalt?: Uint8Array
  ): { adminPublicKeyB64: string; adminSaltB64: string } {
    const ledgerId = this.getLedgerId()
    const salt = explicitSalt ? Buffer.from(explicitSalt) : crypto.randomBytes(16)
    const derived = deriveAdminRevocationKeyPair(passphrase, salt, ledgerId)
    const adminPublicKeyB64 = derived.publicKeyRaw.toString('base64')
    const adminSaltB64 = salt.toString('base64')
    // Zero private key seed buffer immediately
    derived.seedRaw.fill(0)
    this.engine.transaction(() => {
      this.setMeta(META_KEYS.ADMIN_REVOCATION_PUBLIC_KEY_B64, adminPublicKeyB64)
      this.setMeta(META_KEYS.ADMIN_REVOCATION_SALT_B64, adminSaltB64)
    })
    return { adminPublicKeyB64, adminSaltB64 }
  }

  public setAdminRevocationIdentity(adminPublicKeyB64: string, adminSaltB64: string): void {
    this.engine.transaction(() => {
      this.setMeta(META_KEYS.ADMIN_REVOCATION_PUBLIC_KEY_B64, adminPublicKeyB64)
      this.setMeta(META_KEYS.ADMIN_REVOCATION_SALT_B64, adminSaltB64)
    })
  }

  public getAdminRevocationIdentity(): {
    adminPublicKeyB64: string | null
    adminSaltB64: string | null
  } {
    return {
      adminPublicKeyB64: this.getMeta(META_KEYS.ADMIN_REVOCATION_PUBLIC_KEY_B64),
      adminSaltB64: this.getMeta(META_KEYS.ADMIN_REVOCATION_SALT_B64)
    }
  }

  public incrementLocalActorEpoch(): number {
    const current = Number.parseInt(this.getMeta(META_KEYS.LOCAL_ACTOR_EPOCH) ?? '1', 10)
    const next = (Number.isSafeInteger(current) && current >= 1 ? current : 1) + 1
    const deviceId = this.getMeta(META_KEYS.LOCAL_ACTOR_ID)
    this.engine.transaction(() => {
      this.setMeta(META_KEYS.LOCAL_ACTOR_EPOCH, String(next))
      if (deviceId) {
        this.engine.run(
          'UPDATE trusted_devices SET current_actor_epoch = ? WHERE device_id = ?',
          next,
          deviceId
        )
      }
    })
    return next
  }

  public registerTrustedDevice(record: TrustedDeviceRecord): void {
    this.engine.run(
      `INSERT INTO trusted_devices (
        device_id, ledger_id, display_name, platform,
        ed25519_public_key_b64, x25519_public_key_b64,
        current_actor_epoch, min_key_epoch, max_key_epoch,
        status, paired_at, last_seen_at, revoked_at,
        revocation_op_id, revocation_signature_b64
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(device_id) DO UPDATE SET
        display_name = excluded.display_name,
        current_actor_epoch = MAX(trusted_devices.current_actor_epoch, excluded.current_actor_epoch),
        max_key_epoch = MAX(trusted_devices.max_key_epoch, excluded.max_key_epoch),
        last_seen_at = COALESCE(excluded.last_seen_at, trusted_devices.last_seen_at)`,
      record.deviceId,
      record.ledgerId,
      record.displayName,
      record.platform,
      record.ed25519PublicKeyB64,
      record.x25519PublicKeyB64,
      record.currentActorEpoch,
      record.minKeyEpoch,
      record.maxKeyEpoch,
      record.status,
      record.pairedAt,
      record.lastSeenAt,
      record.revokedAt,
      record.revocationOpId,
      record.revocationSignatureB64
    )
  }

  public touchDeviceLastSeen(deviceId: string): void {
    this.engine.run(
      'UPDATE trusted_devices SET last_seen_at = ? WHERE device_id = ?',
      this.nowProvider().toISOString(),
      deviceId
    )
  }

  public getTrustedDevice(deviceId: string): TrustedDeviceRecord | null {
    const row = this.engine.get<TrustedDeviceRow>(
      'SELECT * FROM trusted_devices WHERE device_id = ?',
      deviceId
    )
    return row ? this.mapRow(row) : null
  }

  public listTrustedDevices(): TrustedDeviceRecord[] {
    const ledgerId = this.getLedgerId()
    const rows = this.engine.all<TrustedDeviceRow>(
      'SELECT * FROM trusted_devices WHERE ledger_id = ? ORDER BY paired_at ASC, device_id ASC',
      ledgerId
    )
    return rows.map((r) => this.mapRow(r))
  }

  public listActiveDevices(): TrustedDeviceRecord[] {
    return this.listTrustedDevices().filter((d) => d.status === 'active')
  }

  public getTrustedDeviceAuthMap(): Map<string, TrustedDeviceAuthInfo> {
    const map = new Map<string, TrustedDeviceAuthInfo>()
    for (const d of this.listTrustedDevices()) {
      map.set(d.deviceId, {
        deviceId: d.deviceId,
        ed25519PublicKeyRaw: Buffer.from(d.ed25519PublicKeyB64, 'base64'),
        status: d.status,
        revokedAtKeyEpoch: d.status === 'revoked' ? d.maxKeyEpoch + 1 : null
      })
    }
    return map
  }

  /**
   * Issues a passphrase-authorized device revocation + forward keyEpoch rotation (`N -> N+1`).
   * Revoked device is strictly excluded from X25519 recipients; surviving devices receive new epoch.
   */
  public rotateKeyEpochAndRevokeDevice(input: {
    passphrase: string
    revokedDeviceIds: readonly string[]
    keyManager: KeyManager
    issuedByDeviceId: string
    newMasterKey?: Uint8Array
  }): { bundle: EpochRotationBundle; newMasterKey: Buffer } {
    const ledgerId = this.getLedgerId()
    const admin = this.getAdminRevocationIdentity()
    if (!admin.adminPublicKeyB64 || !admin.adminSaltB64) {
      throw new KeyManagerError(
        'INVALID_ADMIN_SIGNATURE',
        'Recovery Passphrase admin root is not configured for this vault'
      )
    }

    const adminSalt = Buffer.from(admin.adminSaltB64, 'base64')
    const pinnedAdminPublicKeyRaw = Buffer.from(admin.adminPublicKeyB64, 'base64')
    const derivedAdmin = deriveAdminRevocationKeyPair(input.passphrase, adminSalt, ledgerId)
    const derivedPubB64 = derivedAdmin.publicKeyRaw.toString('base64')
    derivedAdmin.seedRaw.fill(0)
    if (derivedPubB64 !== admin.adminPublicKeyB64) {
      throw new KeyManagerError(
        'INVALID_PASSPHRASE',
        'Recovery Passphrase does not match vault AdminRevocationKey'
      )
    }

    const revokeSet = new Set(input.revokedDeviceIds)
    const currentDevices = this.listTrustedDevices()
    const survivingRecipients = currentDevices
      .filter((d) => d.status === 'active' && !revokeSet.has(d.deviceId))
      .map((d) => ({
        deviceId: d.deviceId,
        x25519PublicKeyRaw: Buffer.from(d.x25519PublicKeyB64, 'base64')
      }))

    const previousKeyEpoch = input.keyManager.activeKeyEpoch
    const issued = issueDeviceRevocation({
      passphrase: input.passphrase,
      adminSalt,
      pinnedAdminPublicKeyRaw,
      ledgerIdHex: ledgerId,
      currentKeyEpoch: previousKeyEpoch,
      revokedDeviceIds: [...revokeSet],
      survivingDevices: survivingRecipients,
      issuedAtUtc: this.nowProvider().toISOString()
    })
    const newKeyEpoch = issued.newKeyEpoch
    const bundle: EpochRotationBundle = {
      payload: issued.epochBundlePayload,
      adminSignatureB64: issued.adminSignatureB64
    }

    // Persist rotated key epoch and revoked device status locally
    this.engine.transaction(() => {
      this.storeMasterKeyEpoch({
        ledgerId,
        keyEpoch: newKeyEpoch,
        masterKey: issued.newMasterKey,
        rotatedByActorId: input.issuedByDeviceId,
        setActive: true
      })
      const nowIso = this.nowProvider().toISOString()
      for (const devId of revokeSet) {
        this.engine.run(
          `UPDATE trusted_devices
           SET status = 'revoked', revoked_at = ?, revocation_signature_b64 = ?, max_key_epoch = ?
           WHERE device_id = ? AND ledger_id = ?`,
          nowIso,
          bundle.adminSignatureB64,
          previousKeyEpoch,
          devId,
          ledgerId
        )
      }
      for (const survivor of survivingRecipients) {
        this.engine.run(
          `UPDATE trusted_devices SET max_key_epoch = ? WHERE device_id = ? AND ledger_id = ?`,
          newKeyEpoch,
          survivor.deviceId,
          ledgerId
        )
      }
    })

    input.keyManager.addEpochKey(newKeyEpoch, issued.newMasterKey, true)
    return { bundle, newMasterKey: issued.newMasterKey }
  }

  /**
   * Verifies an incoming EpochRotationBundle against the vault's pinned AdminRevocationKey,
   * unwraps the new epoch master key via local X25519 private key, updates vault_key_ring
   * (retaining historical epochs for decryption), and marks revoked devices immediately.
   */
  public applySignedEpochBundle(input: {
    bundle: EpochRotationBundle
    localDeviceId: string
    localX25519PrivateKeyRaw: Uint8Array
    keyManager: KeyManager
  }): { newKeyEpoch: number; revokedDeviceIds: string[] } {
    const ledgerId = this.getLedgerId()
    const admin = this.getAdminRevocationIdentity()
    if (!admin.adminPublicKeyB64) {
      throw new KeyManagerError(
        'INVALID_ADMIN_SIGNATURE',
        'No pinned AdminRevocationKey public key on this vault'
      )
    }

    if (input.bundle.payload.ledgerId !== ledgerId) {
      throw new KeyManagerError('INVALID_ADMIN_SIGNATURE', 'Epoch bundle ledgerId mismatch')
    }

    const expectedAdminPub = Buffer.from(admin.adminPublicKeyB64, 'base64')
    const unwrapped = verifyAndUnwrapEpochBundle(
      input.bundle.payload,
      input.bundle.adminSignatureB64,
      expectedAdminPub,
      input.localDeviceId,
      input.localX25519PrivateKeyRaw
    )

    const nowIso = this.nowProvider().toISOString()
    const newEpoch = input.bundle.payload.keyEpoch
    const prevEpoch = input.bundle.payload.previousKeyEpoch

    this.engine.transaction(() => {
      this.storeMasterKeyEpoch({
        ledgerId,
        keyEpoch: newEpoch,
        masterKey: unwrapped.masterKey,
        rotatedByActorId: null,
        setActive: newEpoch > input.keyManager.activeKeyEpoch
      })
      for (const revokedId of unwrapped.revokedDeviceIds) {
        this.engine.run(
          `UPDATE trusted_devices
           SET status = 'revoked', revoked_at = ?, revocation_signature_b64 = ?, max_key_epoch = MIN(max_key_epoch, ?)
           WHERE device_id = ? AND ledger_id = ?`,
          nowIso,
          input.bundle.adminSignatureB64,
          prevEpoch,
          revokedId,
          ledgerId
        )
      }
      this.engine.run(
        `UPDATE trusted_devices
         SET max_key_epoch = MAX(max_key_epoch, ?)
         WHERE device_id = ? AND ledger_id = ? AND status = 'active'`,
        newEpoch,
        input.localDeviceId,
        ledgerId
      )
    })

    input.keyManager.addEpochKey(
      newEpoch,
      unwrapped.masterKey,
      newEpoch > input.keyManager.activeKeyEpoch
    )
    return {
      newKeyEpoch: newEpoch,
      revokedDeviceIds: unwrapped.revokedDeviceIds
    }
  }

  private mapRow(row: TrustedDeviceRow): TrustedDeviceRecord {
    return {
      deviceId: row.device_id,
      ledgerId: row.ledger_id,
      displayName: row.display_name,
      platform: row.platform,
      ed25519PublicKeyB64: row.ed25519_public_key_b64,
      x25519PublicKeyB64: row.x25519_public_key_b64,
      currentActorEpoch: row.current_actor_epoch,
      minKeyEpoch: row.min_key_epoch,
      maxKeyEpoch: row.max_key_epoch,
      status: row.status,
      pairedAt: row.paired_at,
      lastSeenAt: row.last_seen_at,
      revokedAt: row.revoked_at,
      revocationOpId: row.revocation_op_id,
      revocationSignatureB64: row.revocation_signature_b64
    }
  }
}
