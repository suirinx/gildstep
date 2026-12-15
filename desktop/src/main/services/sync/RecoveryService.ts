// Dual-Non-Empty Vault Safe Adoption & Mandatory Double-Backup Service (docs/sync-protocol-v1.md §9).
// Strictly forbids silent cross-ledger merging when ledgerId A != ledgerId B and both sides are non-empty.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { SqliteEngine } from '../../db/engine'
import { META_KEYS } from '../../db/schema'
import { decodeGsbackupArchive, encodeGsbackupArchive, KeyManager } from './KeyManager'
import type { DeviceRegistry } from './DeviceRegistry'
import type { CheckpointService } from './CheckpointService'
import type { MergeEngine } from './MergeEngine'
import type { DualVaultAdoptionChoice, DualVaultSummary, SyncTransportId } from './SyncContracts'

const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii')

export type VaultAdoptionDecisionKind =
  | 'same_vault'
  | 'adopt_remote_seamlessly'
  | 'publish_local_seamlessly'
  | 'dual_non_empty_requires_choice'

export interface SecondaryVaultDoubleBackupReceipt {
  gsbackupPath: string
  gsbackupSha256: string
  csvPath: string
  csvSha256: string
  exportedRowCount: number
  verifiedReadBack: boolean
}

function csvEscape(val: unknown): string {
  const s = val === null || val === undefined ? '' : String(val)
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

export class RecoveryService {
  private readonly nowProvider: () => Date

  constructor(options?: { nowProvider?: () => Date }) {
    this.nowProvider = options?.nowProvider ?? (() => new Date())
  }

  public summarizeLocalVault(engine: SqliteEngine): DualVaultSummary {
    const readMetaString = (key: string): string | null => {
      const row = engine.get<{ value_json: string }>(
        'SELECT value_json FROM app_meta WHERE key = ?',
        key
      )
      if (!row?.value_json) return null
      try {
        const parsed = JSON.parse(row.value_json) as unknown
        return typeof parsed === 'string' ? parsed : String(parsed)
      } catch {
        return row.value_json
      }
    }
    const ledgerId = readMetaString(META_KEYS.LEDGER_ID) ?? ''

    const accCountRow = engine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM accounts')
    const opAccCountRow = engine.get<{ cnt: number }>(
      `SELECT COUNT(DISTINCT entity_id) AS cnt FROM ledger_operations WHERE op_type = 'ACCOUNT_CREATE'`
    )
    const accountCount = Math.max(accCountRow?.cnt ?? 0, opAccCountRow?.cnt ?? 0)

    const txEventRow = engine.get<{ cnt: number; min_d: string | null; max_d: string | null }>(
      `SELECT COUNT(*) AS cnt, MIN(event_date) AS min_d, MAX(event_date) AS max_d FROM ledger_events`
    )
    const txOpRow = engine.get<{ cnt: number; min_d: string | null; max_d: string | null }>(
      `SELECT COUNT(*) AS cnt, MIN(business_date) AS min_d, MAX(business_date) AS max_d
       FROM ledger_operations
       WHERE op_type NOT IN ('ACCOUNT_CREATE', 'ACCOUNT_UPDATE', 'ACCOUNT_ARCHIVE', 'DEVICE_PAIR', 'DEVICE_REVOKE', 'KEY_EPOCH_ROTATE')`
    )

    const transactionCount = Math.max(txEventRow?.cnt ?? 0, txOpRow?.cnt ?? 0)
    const earliestCandidates = [txEventRow?.min_d, txOpRow?.min_d].filter(
      (d): d is string => typeof d === 'string' && d.length > 0
    )
    const latestCandidates = [txEventRow?.max_d, txOpRow?.max_d].filter(
      (d): d is string => typeof d === 'string' && d.length > 0
    )
    earliestCandidates.sort()
    latestCandidates.sort()

    const baseCurrency = readMetaString(META_KEYS.BASE_CURRENCY) ?? 'CNY'

    return {
      ledgerId,
      accountCount,
      transactionCount,
      earliestBusinessDate: earliestCandidates[0] ?? null,
      latestBusinessDate: latestCandidates[latestCandidates.length - 1] ?? null,
      baseCurrency
    }
  }

  public classifyVaultAdoption(
    local: DualVaultSummary,
    remote: DualVaultSummary
  ): VaultAdoptionDecisionKind {
    if (local.ledgerId && remote.ledgerId && local.ledgerId === remote.ledgerId) {
      return 'same_vault'
    }
    const localEmpty = local.accountCount === 0 && local.transactionCount === 0
    const remoteEmpty = remote.accountCount === 0 && remote.transactionCount === 0

    if (localEmpty && !remoteEmpty) return 'adopt_remote_seamlessly'
    if (!localEmpty && remoteEmpty) return 'publish_local_seamlessly'
    if (localEmpty && remoteEmpty) return 'adopt_remote_seamlessly'
    return 'dual_non_empty_requires_choice'
  }

  /**
   * Mandatory Double Backup before switching a non-empty secondary vault to a primary vault:
   * 1. Verifies DB integrity (`PRAGMA integrity_check` + `foreign_key_check`).
   * 2. Exports passphrase-encrypted `.gsbackup` and verifies read-back decryption + SQLite header.
   * 3. Exports human-readable CSV archive of all transactions and verifies read-back.
   */
  public exportSecondaryVaultDoubleBackup(input: {
    engine: SqliteEngine
    passphrase: string
    outputDir: string
  }): SecondaryVaultDoubleBackupReceipt {
    if (!input.passphrase || input.passphrase.length < 4) {
      throw new Error('Passphrase is required for mandatory secondary vault .gsbackup export')
    }

    const integrity = input.engine.pragmaIntegrityCheck()
    if (!integrity.ok) {
      throw new Error(`Local vault failed PRAGMA integrity_check: ${integrity.messages.join('; ')}`)
    }
    const fk = input.engine.pragmaForeignKeyCheck()
    if (!fk.ok) {
      throw new Error(`Local vault failed PRAGMA foreign_key_check (${fk.violations.length} violations)`)
    }

    fs.mkdirSync(input.outputDir, { recursive: true })
    const stamp = this.nowProvider().toISOString().replace(/[:.]/g, '-')
    const tmpSqlitePath = path.join(input.outputDir, `.tmp-snapshot-${stamp}-${crypto.randomBytes(4).toString('hex')}.sqlite`)
    const gsbackupPath = path.join(input.outputDir, `gildstep-secondary-backup-${stamp}.gsbackup`)
    const csvPath = path.join(input.outputDir, `gildstep-secondary-transactions-${stamp}.csv`)

    let sqliteBytes: Buffer
    try {
      input.engine.vacuumInto(tmpSqlitePath)
      sqliteBytes = fs.readFileSync(tmpSqlitePath)
    } finally {
      if (fs.existsSync(tmpSqlitePath)) {
        fs.unlinkSync(tmpSqlitePath)
      }
    }

    if (sqliteBytes.length < SQLITE_MAGIC.length || !sqliteBytes.subarray(0, 16).equals(SQLITE_MAGIC)) {
      throw new Error('Snapshot export does not begin with SQLite format 3 header')
    }

    // 1. Encrypt .gsbackup and verify read-back!
    const encoded = encodeGsbackupArchive(sqliteBytes, input.passphrase, {
      compression: 'gzip',
      createdAt: this.nowProvider().toISOString()
    })
    fs.writeFileSync(gsbackupPath, encoded.frame)
    const readBackArchive = fs.readFileSync(gsbackupPath)
    const verified = decodeGsbackupArchive(readBackArchive, input.passphrase)
    if (!verified.plaintext.subarray(0, 16).equals(SQLITE_MAGIC)) {
      throw new Error('Read-back verification of .gsbackup failed')
    }
    const gsbackupSha256 = crypto.createHash('sha256').update(readBackArchive).digest('hex')

    // 2. Export human-readable CSV archive and verify read-back!
    const opRows = input.engine.all<{
      operation_id: string
      business_date: string
      op_type: string
      entity_type: string
      entity_id: string
      payload_json: string
      recorded_at_utc: string
    }>(
      `SELECT operation_id, business_date, op_type, entity_type, entity_id, payload_json, recorded_at_utc
       FROM ledger_operations
       ORDER BY business_date ASC, actor_seq ASC`
    )

    const csvLines: string[] = [
      'operation_id,business_date,op_type,entity_type,entity_id,account_id,instrument_id,quantity,unit_price,gross_amount,fee,tax,currency,note,recorded_at_utc'
    ]
    for (const row of opRows) {
      let p: Record<string, unknown> = {}
      try {
        p = JSON.parse(row.payload_json) as Record<string, unknown>
      } catch {
        p = {}
      }
      csvLines.push(
        [
          row.operation_id,
          row.business_date,
          row.op_type,
          row.entity_type,
          row.entity_id,
          p.accountId ?? '',
          p.instrumentId ?? p.symbol ?? '',
          p.quantity ?? '',
          p.unitPrice ?? '',
          p.grossAmount ?? '',
          p.fee ?? '',
          p.tax ?? '',
          p.currency ?? '',
          p.note ?? '',
          row.recorded_at_utc
        ]
          .map(csvEscape)
          .join(',')
      )
    }

    const csvContent = `${csvLines.join('\n')}\n`
    fs.writeFileSync(csvPath, csvContent, 'utf8')
    const csvReadBack = fs.readFileSync(csvPath)
    if (csvReadBack.byteLength === 0) {
      throw new Error('Read-back verification of secondary CSV archive failed')
    }
    const csvSha256 = crypto.createHash('sha256').update(csvReadBack).digest('hex')

    return {
      gsbackupPath,
      gsbackupSha256,
      csvPath,
      csvSha256,
      exportedRowCount: opRows.length,
      verifiedReadBack: true
    }
  }

  /**
   * Switches a secondary device to the user-selected primary vault ONLY AFTER both verified
   * `.gsbackup` and `.csv` safety exports exist on disk.
   */
  public adoptPrimaryVaultAfterDoubleBackup(input: {
    engine: SqliteEngine
    choice: DualVaultAdoptionChoice
    primaryKeyRing: ReadonlyArray<{ keyEpoch: number; masterKey: Uint8Array; isActive: boolean }>
    primaryAdminIdentity?: { adminPublicKeyB64: string; adminSaltB64: string } | null
    primaryCheckpointPacket?: Uint8Array | null
    deviceRegistry: DeviceRegistry
    checkpointService: CheckpointService
    mergeEngine: MergeEngine
    keyManager: KeyManager
    localDeviceId: string
    transportId: SyncTransportId
  }): { adoptedLedgerId: string; newActorEpoch: number } {
    if (
      !input.choice.secondaryBackupGsbackupPath ||
      !fs.existsSync(input.choice.secondaryBackupGsbackupPath) ||
      fs.statSync(input.choice.secondaryBackupGsbackupPath).size === 0
    ) {
      throw new Error(
        'Refusing dual-vault switch: verified .gsbackup archive of secondary vault is missing'
      )
    }
    if (
      !input.choice.secondaryBackupCsvPath ||
      !fs.existsSync(input.choice.secondaryBackupCsvPath) ||
      fs.statSync(input.choice.secondaryBackupCsvPath).size === 0
    ) {
      throw new Error(
        'Refusing dual-vault switch: verified CSV transaction archive of secondary vault is missing'
      )
    }

    const primaryLedgerId = input.choice.primaryLedgerId

    input.engine.transaction(() => {
      // Clear secondary vault synced tables cleanly
      input.engine.run('DELETE FROM sync_checkpoint_acks')
      input.engine.run('DELETE FROM sync_checkpoints')
      input.engine.run('DELETE FROM sync_conflicts')
      input.engine.run('DELETE FROM sync_cursors')
      input.engine.run('DELETE FROM sync_inbox')
      input.engine.run('DELETE FROM sync_outbox')
      input.engine.run('DELETE FROM ledger_operations')
      input.engine.run('DELETE FROM vault_key_ring')

      input.engine.run(
        `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        META_KEYS.LEDGER_ID,
        JSON.stringify(primaryLedgerId),
        this.nowProvider().toISOString()
      )
    })

    const newActorEpoch = input.deviceRegistry.incrementLocalActorEpoch()

    // Import primary vault key ring
    for (const entry of input.primaryKeyRing) {
      input.deviceRegistry.storeMasterKeyEpoch({
        ledgerId: primaryLedgerId,
        keyEpoch: entry.keyEpoch,
        masterKey: entry.masterKey,
        rotatedByActorId: null,
        setActive: entry.isActive
      })
      input.keyManager.addEpochKey(entry.keyEpoch, entry.masterKey, entry.isActive)
    }

    if (input.primaryAdminIdentity) {
      input.deviceRegistry.setAdminRevocationIdentity(
        input.primaryAdminIdentity.adminPublicKeyB64,
        input.primaryAdminIdentity.adminSaltB64
      )
    }

    // Re-bind local device row to adopted ledgerId
    input.engine.run(
      `UPDATE trusted_devices SET ledger_id = ?, current_actor_epoch = ? WHERE device_id = ?`,
      primaryLedgerId,
      newActorEpoch,
      input.localDeviceId
    )

    if (input.primaryCheckpointPacket) {
      input.checkpointService.applyCheckpointPacket({
        packetBytes: input.primaryCheckpointPacket,
        mergeEngine: input.mergeEngine,
        transportId: input.transportId,
        localDeviceId: input.localDeviceId
      })
    }

    return { adoptedLedgerId: primaryLedgerId, newActorEpoch }
  }
}
