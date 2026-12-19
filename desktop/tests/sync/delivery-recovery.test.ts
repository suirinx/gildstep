import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { FolderTransport, createGildstepSyncEngine } from '../../src/main/services/sync'

const cleanup: Array<() => void> = []
afterEach(() => {
  vi.restoreAllMocks()
  while (cleanup.length) cleanup.pop()!()
})

function setup() {
  const engine = new SqliteEngine(':memory:')
  cleanup.push(() => engine.close())
  initializeFreshDatabase(engine, { profile: 'real' })
  const peer = createGildstepSyncEngine({ engine })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-recovery-'))
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  const ledgerId = peer.identity.ledgerId
  const folder = new FolderTransport({ rootDir: dir, ledgerId })
  peer.coordinator.registerTransport(folder)
  const deposit = () => peer.outboxWriter.emitOperation({
    businessDate: '2026-06-15', opType: 'DEPOSIT', entityType: 'ledger_event',
    entityId: 'deposit', payload: { accountId: 'acc', grossAmount: '12.34', currency: 'USD' }
  })
  return { ...peer, folder, deposit, dir, ledgerId }
}

it('replays the same download after missing bytes or a failed merge, even without a restart', async () => {
  const { folder, coordinator, operationStore, mergeEngine, deposit, keyManager } = setup()
  const op = deposit()
  const bytes = keyManager.encodePacket({
    kind: 'op_batch', keyEpoch: 1,
    plaintext: Buffer.from(JSON.stringify({ operations: [op] })), compression: 'gzip'
  })
  await folder.connect()
  await folder.upload([{ kind: 'op_batch', keyEpoch: 1, bytes, objectName: 'abc123456789abcd.bin', packetSha256: 'stub' }])
  vi.spyOn(folder, 'download').mockResolvedValueOnce([])
  await expect(coordinator.syncNow()).rejects.toThrow('Incomplete sync download')
  expect(operationStore.getRemoteChangeToken('folder_saf')).toBeNull()
  const ingest = vi.spyOn(mergeEngine, 'ingestOperations')
    .mockImplementationOnce(() => { throw new Error('projection failed') })
  await expect(coordinator.syncNow()).rejects.toThrow('projection failed')
  expect(operationStore.getRemoteChangeToken('folder_saf')).toBeNull()
  await coordinator.syncNow()
  expect(ingest).toHaveBeenCalledTimes(2)
  expect(operationStore.listAllOperations()).toHaveLength(1)
  expect(operationStore.getRemoteChangeToken('folder_saf')).toBeTruthy()
})

it('does not clear the outbox on a missing or mismatched upload receipt', async () => {
  const { folder, coordinator, operationStore, deposit } = setup()
  deposit()
  vi.spyOn(folder, 'upload').mockResolvedValueOnce([]).mockImplementationOnce(async ([o]) => [
    { objectId: 'stub', objectName: o.objectName, packetSha256: 'wrong', alreadyExisted: false }
  ])
  await expect(coordinator.syncNow()).rejects.toThrow('Missing upload confirmation')
  await expect(coordinator.syncNow()).rejects.toThrow('Invalid upload confirmation')
  expect(operationStore.countPendingOutbox()).toBe(1)
  expect((await coordinator.syncNow())[0].uploadedOps).toBe(1)
  expect(operationStore.countPendingOutbox()).toBe(0)
})

it('accepts legacy Android checkpoints and sends cross-platform progress', async () => {
  const { folder, coordinator, operationStore, deposit, ledgerId, keyManager } = setup()
  const op = deposit()
  const bytes = keyManager.encodePacket({
    kind: 'checkpoint', keyEpoch: 1, compression: 'gzip',
    plaintext: Buffer.from(JSON.stringify({
      checkpointId: 'legacy-android', ledgerId, keyEpoch: 1, rulesVersion: 1,
      versionVector: { [op.actorId + ':1']: 1 }, operations: [op], appliedOperationIds: [op.operationId]
    }))
  })
  await folder.connect()
  await folder.upload([{ kind: 'checkpoint', keyEpoch: 1, bytes, objectName: 'bbbb123456789abc.bin', packetSha256: 'stub' }])
  const publish = vi.spyOn(folder, 'publishProgress')
  await coordinator.syncNow()
  expect(operationStore.getCheckpointRecord('legacy-android')?.coveredChunkRefs).toEqual([])
  const ack = publish.mock.calls.find(([msg]) => msg.kind === 'ack')![0]
  expect(JSON.parse(keyManager.decodePacket(ack.bytes).plaintext.toString())).toMatchObject({
    checkpointId: 'legacy-android', ledgerId
  })
})

it('does not prune a folder from a checkpoint that was never uploaded there', async () => {
  const { folder, coordinator, checkpointService, identity, deposit } = setup()
  deposit()
  await coordinator.syncNow()
  const files = fs.readdirSync(path.join(folder.vaultDir, 'operations'))
  checkpointService.buildFullHistoryCheckpoint({
    coveredChunkRefs: files.map((f) => 'operations/' + f), localDeviceId: identity.deviceId
  })
  await coordinator.syncNow()
  expect(fs.readdirSync(path.join(folder.vaultDir, 'operations'))).toEqual(files)
})

it('tracks delivery per folder even after direct ACK, and does not replay on switching back', async () => {
  const { coordinator, operationStore, folder, deposit, dir, ledgerId } = setup()
  const op = deposit()
  operationStore.markOutboxAcked([op.operationId])
  expect((await coordinator.syncNow())[0].uploadedOps).toBe(1)
  expect((await coordinator.syncNow())[0].uploadedOps).toBe(0)
  const other = new FolderTransport({ rootDir: path.join(dir, 'other'), ledgerId })
  coordinator.registerTransport(other)
  expect((await coordinator.syncNow())[0].uploadedOps).toBe(1)
  expect(fs.readdirSync(path.join(other.vaultDir, 'operations'))).toHaveLength(1)
  coordinator.registerTransport(folder)
  expect((await coordinator.syncNow())[0].uploadedOps).toBe(0)
  await expect(coordinator.syncNow('webdav')).rejects.toThrow('Sync destination is unavailable')
})
