// Local Folder / Synced Directory Transport (mirrors Android SAF Directory Tree opaque layout).
// Uses atomic stage-temp-fsync-rename writes so peers NEVER observe half-written encrypted files.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  DiscoveredChanges,
  DownloadedSyncObject,
  EncryptedProgressHead,
  EncryptedSyncObject,
  RemoteObjectRef,
  SyncTransport,
  SyncTransportCapabilities,
  TransportCursor,
  UploadReceipt
} from '../SyncContracts'
import type { PrunableSyncTransport } from '../SyncCoordinator'
import {
  OPAQUE_OBJECT_FOLDERS,
  SyncTransportError,
  computeOpaqueVaultId,
  sha256HexBytes
} from '../SyncTransport'

const ALL_FOLDERS: ReadonlyArray<{ kind: RemoteObjectRef['kind']; folder: string }> = [
  { kind: 'bootstrap', folder: OPAQUE_OBJECT_FOLDERS.bootstrap },
  { kind: 'checkpoint', folder: OPAQUE_OBJECT_FOLDERS.checkpoint },
  { kind: 'op_batch', folder: OPAQUE_OBJECT_FOLDERS.op_batch },
  { kind: 'head', folder: OPAQUE_OBJECT_FOLDERS.head },
  { kind: 'ack', folder: OPAQUE_OBJECT_FOLDERS.ack }
]

export interface FolderTransportOptions {
  rootDir: string
  ledgerId: string
}

function assertSafeObjectName(name: string): void {
  if (
    !name ||
    name.includes('/') ||
    name.includes('\\') ||
    name.includes('..') ||
    !name.endsWith('.bin')
  ) {
    throw new SyncTransportError(
      'POLICY_VIOLATION',
      `Invalid opaque sync object filename: ${name}`,
      { retryable: false }
    )
  }
}

/**
 * Atomic file write: creates sibling `.tmp-<random>.part`, writes + fsyncs, then renames atomically.
 */
function atomicWriteFile(destPath: string, bytes: Uint8Array): void {
  const dir = path.dirname(destPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.tmp-${crypto.randomBytes(8).toString('hex')}.part`)
  let fd: number | null = null
  try {
    fd = fs.openSync(tmpPath, 'wx')
    fs.writeSync(fd, bytes, 0, bytes.byteLength)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = null
    fs.renameSync(tmpPath, destPath)
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
    }
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath)
      } catch {
        // ignore
      }
    }
    throw err
  }
}

export class FolderTransport implements SyncTransport, PrunableSyncTransport {
  public readonly id = 'folder_saf' as const
  public readonly policy = 'LocalLanPolicy' as const
  public readonly capabilities: SyncTransportCapabilities = {
    supportsIncrementalChangeFeed: false,
    supportsResumableUpload: false,
    supportsDirectBidirectionalHttp: false,
    supportsConditionalWrite: false,
    maxBatchBytes: 256 * 1024
  }

  public readonly vaultDir: string
  private readonly rootDir: string
  private readonly opaqueVaultId: string

  constructor(options: FolderTransportOptions) {
    this.rootDir = path.resolve(options.rootDir)
    this.opaqueVaultId = computeOpaqueVaultId(options.ledgerId, 'gildstep-folder-vault')
    this.vaultDir = path.join(this.rootDir, this.opaqueVaultId)
  }

  public get deliveryScope(): string {
    return this.vaultDir
  }

  public async connect(): Promise<void> {
    fs.mkdirSync(this.vaultDir, { recursive: true })
    for (const sub of ALL_FOLDERS) {
      fs.mkdirSync(path.join(this.vaultDir, sub.folder), { recursive: true })
    }
  }

  public async disconnect(): Promise<void> {
    // Nothing to close
  }

  public async discoverChanges(_cursor: TransportCursor): Promise<DiscoveredChanges> {
    const refs: RemoteObjectRef[] = []
    for (const sub of ALL_FOLDERS) {
      const dir = path.join(this.vaultDir, sub.folder)
      if (!fs.existsSync(dir)) continue
      const entries = fs.readdirSync(dir, { withFileTypes: true })
      for (const entry of entries) {
        // Ignore temporary atomic staging files (.tmp-*.part)
        if (!entry.isFile() || entry.name.startsWith('.tmp-') || !entry.name.endsWith('.bin')) {
          continue
        }
        const fullPath = path.join(dir, entry.name)
        const stat = fs.statSync(fullPath)
        refs.push({
          kind: sub.kind,
          objectId: `${sub.folder}/${entry.name}`,
          etag: `${stat.size}-${Math.floor(stat.mtimeMs)}`,
          sizeBytes: stat.size
        })
      }
    }
    refs.sort((a, b) => a.objectId.localeCompare(b.objectId))
    const tokenHash = crypto
      .createHash('sha256')
      .update(refs.map((r) => `${r.objectId}:${r.etag}`).join('|'), 'utf8')
      .digest('hex')
      .slice(0, 24)
    return {
      refs,
      nextChangeToken: tokenHash,
      fullRescanPerformed: true
    }
  }

  public async upload(objects: readonly EncryptedSyncObject[]): Promise<UploadReceipt[]> {
    const receipts: UploadReceipt[] = []
    for (const obj of objects) {
      assertSafeObjectName(obj.objectName)
      const folder = OPAQUE_OBJECT_FOLDERS[obj.kind]
      const objectId = `${folder}/${obj.objectName}`
      const destPath = path.join(this.vaultDir, folder, obj.objectName)
      const alreadyExisted = fs.existsSync(destPath)
      if (!alreadyExisted || obj.kind === 'bootstrap' || obj.kind === 'head' || obj.kind === 'ack') {
        atomicWriteFile(destPath, obj.bytes)
      }
      receipts.push({
        objectId,
        objectName: obj.objectName,
        packetSha256: obj.packetSha256,
        etag: sha256HexBytes(obj.bytes).slice(0, 16),
        alreadyExisted
      })
    }
    return receipts
  }

  public async download(refs: readonly RemoteObjectRef[]): Promise<DownloadedSyncObject[]> {
    const downloaded: DownloadedSyncObject[] = []
    for (const ref of refs) {
      const fullPath = this.resolveObjectPath(ref.objectId)
      if (!fs.existsSync(fullPath)) continue
      const bytes = new Uint8Array(fs.readFileSync(fullPath))
      downloaded.push({
        ref,
        bytes,
        etag: sha256HexBytes(bytes).slice(0, 16)
      })
    }
    return downloaded
  }

  public async publishProgress(progress: EncryptedProgressHead): Promise<void> {
    const fileName = `${progress.deviceIdHash}.bin`
    assertSafeObjectName(fileName)
    const folder = OPAQUE_OBJECT_FOLDERS[progress.kind]
    const destPath = path.join(this.vaultDir, folder, fileName)
    atomicWriteFile(destPath, progress.bytes)
  }

  public async deleteObjects(objectIds: readonly string[]): Promise<void> {
    for (const objectId of objectIds) {
      const fullPath = this.resolveObjectPath(objectId)
      if (fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath)
      }
    }
  }

  private resolveObjectPath(objectId: string): string {
    const normalized = path.resolve(this.vaultDir, objectId)
    if (!normalized.startsWith(this.vaultDir + path.sep)) {
      throw new SyncTransportError('POLICY_VIOLATION', `Path traversal rejected: ${objectId}`, {
        retryable: false
      })
    }
    return normalized
  }
}
