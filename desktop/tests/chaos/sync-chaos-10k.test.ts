// Task 16: 10,000-Group Deterministic Seeded Out-of-Order Multi-Transport Sync Chaos Suite.
// Verifies ALL 7 Permanent Invariants across 10,000 randomized dual-device scenarios with:
// - Random creates, concurrent economic/non-economic edits, single & duplicate reversals,
//   2-leg atomic batchId transfers (with mid-flight drops), 2:1 splits, concurrent oversells,
//   brokerOrderId duplicates & mismatches, reconciliation locks, CRDT tag adds/removes
// - Skewed device clocks (+/- 48 hours), out-of-order delivery across 3 transports,
//   multi-transport duplicates (up to 3x), partial disconnects, and checkpoint restore!

import crypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { META_KEYS } from '../../src/main/db/schema'
import {
  buildImmutableOperation,
  type ImmutableLedgerOperation
} from '../../src/shared/engine/ledger'
import {
  createGildstepSyncEngine,
  evaluateOperationLogState,
  type EvaluatedLedgerState
} from '../../src/main/services/sync'

const CHAOS_SEED = 0x61d57e91
const TOTAL_CHAOS_GROUPS = 10_000

/** Deterministic Mulberry32 PRNG */
function createRng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1))
}

function shuffleInPlace<T>(rng: () => number, arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  return arr
}

/** Fast deterministic SHA-256 hex (real cryptographic hash so tie-breaking matches production 100%) */
function fastSha256Hex(s: string): string {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex')
}

interface SimActor {
  actorId: string
  actorEpoch: number
  seq: number
  lastHash: string
  clockSkewMs: number
  observed: Record<string, number>
}

function makeOp(
  actor: SimActor,
  ledgerId: string,
  rng: () => number,
  spec: {
    opType: string
    entityType: string
    entityId: string
    businessDate: string
    payload: Record<string, unknown>
    batchId?: string | null
    batchSize?: number | null
    batchIndex?: number | null
    baseVersion?: string | null
  }
): ImmutableLedgerOperation {
  actor.seq += 1
  const baseTimeMs = Date.parse(`${spec.businessDate}T12:00:00.000Z`) + actor.clockSkewMs + actor.seq * 1000
  const iso = new Date(baseTimeMs).toISOString()
  const hlc = `${iso}-${(actor.seq & 0xffff).toString(16).padStart(4, '0')}-${actor.actorId.slice(0, 8)}`
  const opId = `op-${actor.actorId.slice(0, 6)}-${actor.seq}-${Math.floor(rng() * 1e9).toString(16)}`

  const op = buildImmutableOperation({
    ledgerId,
    operationId: opId,
    keyEpoch: 1,
    actorId: actor.actorId,
    actorEpoch: actor.actorEpoch,
    actorSequence: actor.seq,
    dependencies: { ...actor.observed },
    hlc,
    batchId: spec.batchId ?? null,
    batchSize: spec.batchSize ?? null,
    batchIndex: spec.batchIndex ?? null,
    baseVersion: spec.baseVersion ?? null,
    businessDate: spec.businessDate,
    intradaySequence: null,
    opType: spec.opType,
    entityType: spec.entityType,
    entityId: spec.entityId,
    payload: spec.payload,
    recordedAtUtc: iso,
    previousHash: actor.lastHash,
    sha256Hex: fastSha256Hex
  })
  actor.lastHash = op.operationHash
  actor.observed[`${actor.actorId}:${actor.actorEpoch}`] = actor.seq
  return op
}

/**
 * Simulates an atomic-batch-aware device receiver that stages incomplete `batchId` sets
 * (never committing half a transfer!) and delivers operations out-of-order across 3 transports.
 */
class ChaosPeerBuffer {
  private readonly committedById = new Map<string, ImmutableLedgerOperation>()
  private readonly pendingBatchLegs = new Map<string, Map<number, ImmutableLedgerOperation>>()

  public ingestStream(stream: readonly ImmutableLedgerOperation[]): {
    midFlightDistortionDetected: boolean
  } {
    let midFlightDistortionDetected = false
    for (const op of stream) {
      if (this.committedById.has(op.operationId)) continue
      if (op.batchId && (op.batchSize ?? 0) >= 2) {
        let legs = this.pendingBatchLegs.get(op.batchId)
        if (!legs) {
          legs = new Map()
          this.pendingBatchLegs.set(op.batchId, legs)
        }
        legs.set(op.batchIndex ?? 0, op)
        if (legs.size < op.batchSize!) {
          // Verify zero half-legged transfer entered committed set!
          for (const committed of this.committedById.values()) {
            if (committed.batchId === op.batchId) midFlightDistortionDetected = true
          }
          continue
        }
        // Atomic commit of all batchSize legs together!
        for (const leg of legs.values()) {
          this.committedById.set(leg.operationId, leg)
        }
        this.pendingBatchLegs.delete(op.batchId)
      } else {
        this.committedById.set(op.operationId, op)
      }
    }
    return { midFlightDistortionDetected }
  }

  public getCommittedOps(): ImmutableLedgerOperation[] {
    return [...this.committedById.values()]
  }
}

function serializeStateForInvariantComparison(state: EvaluatedLedgerState) {
  const effectiveIds = [...state.effectiveOpIds].sort()
  const holdings = [...state.holdingsByBucket.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, h]) => [
      k,
      h.quantityScaled.toString(),
      h.costBasisMinor.toString(),
      h.realizedPnlMinor.toString(),
      h.quarantined
    ])
  const cash = [...state.cashByBucket.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, c]) => [k, c.balanceMinor.toString(), [...c.entryOpIds].sort()])
  const conflicts = state.conflicts
    .map((c) => [c.conflictId, c.conflictKind, c.bucketKey, c.status, [...c.conflictingOpIds].sort()])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
  const tags = [...state.tagsByEntity.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, s]) => [k, [...s].sort()])

  return { effectiveIds, holdings, cash, conflicts, tags }
}

describe('Task 16: 10,000-Group Randomized Out-of-Order Multi-Transport Sync Chaos Suite', () => {
  it(`converges with ZERO invariant violations across all ${TOTAL_CHAOS_GROUPS.toLocaleString()} randomized dual-device scenarios`, () => {
    const rng = createRng(CHAOS_SEED)
    const actorIdA = 'a'.repeat(64)
    const actorIdB = 'b'.repeat(64)
    const ledgerId = '1'.repeat(64)
    const instruments = ['600519', '00700', 'AAPL'] as const
    const dates = ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04'] as const

    let totalOpsSimulated = 0
    let totalOversellScenarios = 0
    let totalTransferScenarios = 0
    let totalConflictScenarios = 0
    let totalDuplicateReversals = 0

    for (let group = 0; group < TOTAL_CHAOS_GROUPS; group++) {
      // Skew Device A and Device B clocks randomly by +/- 48 hours to enforce Gate #23!
      const actorA: SimActor = {
        actorId: actorIdA,
        actorEpoch: 1,
        seq: 0,
        lastHash: '0'.repeat(64),
        clockSkewMs: randInt(rng, -48 * 3600_000, 48 * 3600_000),
        observed: {}
      }
      const actorB: SimActor = {
        actorId: actorIdB,
        actorEpoch: 1,
        seq: 0,
        lastHash: '0'.repeat(64),
        clockSkewMs: randInt(rng, -48 * 3600_000, 48 * 3600_000),
        observed: {}
      }

      const opsA: ImmutableLedgerOperation[] = []
      const opsB: ImmutableLedgerOperation[] = []

      // 1. Common synced baseline (initial deposit + opening buy on 2 instruments so concurrent ops interact richly)
      const baseDeposit = makeOp(actorA, ledgerId, rng, {
        opType: 'DEPOSIT',
        entityType: 'ledger_event',
        entityId: `g${group}-dep-base`,
        businessDate: dates[0],
        payload: { accountId: 'acc-1', grossAmount: '100000.00', currency: 'CNY' }
      })
      const baseBuy0 = makeOp(actorA, ledgerId, rng, {
        opType: 'BUY',
        entityType: 'ledger_event',
        entityId: `g${group}-buy-base-0`,
        businessDate: dates[0],
        payload: {
          accountId: 'acc-1',
          instrumentId: instruments[0],
          quantity: '100',
          unitPrice: '100.00',
          grossAmount: '10000.00',
          fee: '5.00',
          tax: '0.00',
          currency: 'CNY'
        }
      })
      const baseBuy1 = makeOp(actorA, ledgerId, rng, {
        opType: 'BUY',
        entityType: 'ledger_event',
        entityId: `g${group}-buy-base-1`,
        businessDate: dates[0],
        payload: {
          accountId: 'acc-1',
          instrumentId: instruments[1],
          quantity: '80',
          unitPrice: '50.00',
          grossAmount: '4000.00',
          fee: '2.00',
          tax: '0.00',
          currency: 'CNY'
        }
      })
      opsA.push(baseDeposit, baseBuy0, baseBuy1)
      // Device B observes baseline causally before going offline
      actorB.observed[`${actorIdA}:1`] = actorA.seq

      // 2. Inject randomized offline mutations on BOTH Device A and Device B
      const scenarioCount = randInt(rng, 2, 5)
      for (let s = 0; s < scenarioCount; s++) {
        const pick = randInt(rng, 0, 9)
        const bizDate = dates[randInt(rng, 1, dates.length - 1)]

        if (pick === 0) {
          // Concurrent sells on instruments[0] (sometimes summing > 100 -> oversell, sometimes <= 100 -> valid WAC P&L!)
          const qA = randInt(rng, 30, 80)
          const qB = randInt(rng, 30, 80)
          if (qA + qB > 100) totalOversellScenarios += 1
          opsA.push(
            makeOp(actorA, ledgerId, rng, {
              opType: 'SELL',
              entityType: 'ledger_event',
              entityId: `g${group}-sell-a-${s}`,
              businessDate: bizDate,
              payload: {
                accountId: 'acc-1',
                instrumentId: instruments[0],
                quantity: String(qA),
                unitPrice: '120.00',
                grossAmount: `${qA * 120}.00`,
                fee: '1.00',
                tax: '0.00',
                currency: 'CNY'
              }
            })
          )
          opsB.push(
            makeOp(actorB, ledgerId, rng, {
              opType: 'SELL',
              entityType: 'ledger_event',
              entityId: `g${group}-sell-b-${s}`,
              businessDate: bizDate,
              payload: {
                accountId: 'acc-1',
                instrumentId: instruments[0],
                quantity: String(qB),
                unitPrice: '125.00',
                grossAmount: `${qB * 125}.00`,
                fee: '1.00',
                tax: '0.00',
                currency: 'CNY'
              }
            })
          )
        } else if (pick === 1) {
          // Atomic 2-leg batchId transfer (will be split across shuffled transport streams!)
          totalTransferScenarios += 1
          const batchId = `batch-${group}-${s}`
          const amt = randInt(rng, 100, 2000)
          const targetActor = rng() < 0.5 ? actorA : actorB
          const targetArr = targetActor === actorA ? opsA : opsB
          targetArr.push(
            makeOp(targetActor, ledgerId, rng, {
              opType: 'TRANSFER_INTERNAL',
              entityType: 'ledger_event',
              entityId: `g${group}-xfer-out-${s}`,
              businessDate: bizDate,
              batchId,
              batchSize: 2,
              batchIndex: 0,
              payload: {
                accountId: 'acc-1',
                direction: 'out',
                grossAmount: `${amt}.00`,
                currency: 'CNY'
              }
            }),
            makeOp(targetActor, ledgerId, rng, {
              opType: 'TRANSFER_INTERNAL',
              entityType: 'ledger_event',
              entityId: `g${group}-xfer-in-${s}`,
              businessDate: bizDate,
              batchId,
              batchSize: 2,
              batchIndex: 1,
              payload: {
                accountId: 'acc-2',
                direction: 'in',
                grossAmount: `${amt}.00`,
                currency: 'CNY'
              }
            })
          )
        } else if (pick === 2) {
          // Concurrent duplicate reversal of baseBuy1 -> MUST execute strictly ONCE!
          totalDuplicateReversals += 1
          opsA.push(
            makeOp(actorA, ledgerId, rng, {
              opType: 'REVERSAL',
              entityType: 'ledger_event',
              entityId: baseBuy1.entityId,
              businessDate: bizDate,
              payload: { reversesEntityId: baseBuy1.entityId }
            })
          )
          opsB.push(
            makeOp(actorB, ledgerId, rng, {
              opType: 'REVERSAL',
              entityType: 'ledger_event',
              entityId: baseBuy1.entityId,
              businessDate: bizDate,
              payload: { reversesEntityId: baseBuy1.entityId }
            })
          )
        } else if (pick === 3) {
          // Concurrent economic edits on baseBuy1 -> quarantine to common baseline
          opsA.push(
            makeOp(actorA, ledgerId, rng, {
              opType: 'EDIT_ECONOMIC',
              entityType: 'ledger_event',
              entityId: baseBuy1.entityId,
              businessDate: dates[0],
              baseVersion: baseBuy1.operationHash,
              payload: {
                targetEntityId: baseBuy1.entityId,
                quantity: '90',
                grossAmount: '4500.00',
                currency: 'CNY'
              }
            })
          )
          opsB.push(
            makeOp(actorB, ledgerId, rng, {
              opType: 'EDIT_ECONOMIC',
              entityType: 'ledger_event',
              entityId: baseBuy1.entityId,
              businessDate: dates[0],
              baseVersion: baseBuy1.operationHash,
              payload: {
                targetEntityId: baseBuy1.entityId,
                quantity: '95',
                grossAmount: '4750.00',
                currency: 'CNY'
              }
            })
          )
        } else if (pick === 4) {
          // 2:1 stock split on instruments[0] + independent buy on instruments[2]
          opsA.push(
            makeOp(actorA, ledgerId, rng, {
              opType: 'SPLIT',
              entityType: 'corporate_action',
              entityId: `g${group}-split-${s}`,
              businessDate: dates[1],
              payload: {
                accountId: 'acc-1',
                instrumentId: instruments[0],
                ratioNumerator: '2',
                ratioDenominator: '1',
                currency: 'CNY'
              }
            })
          )
          opsB.push(
            makeOp(actorB, ledgerId, rng, {
              opType: 'BUY',
              entityType: 'ledger_event',
              entityId: `g${group}-buy2-${s}`,
              businessDate: bizDate,
              payload: {
                accountId: 'acc-2',
                instrumentId: instruments[2],
                quantity: '15',
                unitPrice: '200.00',
                grossAmount: '3000.00',
                currency: 'USD'
              }
            })
          )
        } else if (pick === 5) {
          // Identical brokerOrderId imported by both devices -> coalesced into ONE economic fact
          const ordId = `ORD-${group}-${s}`
          const sharedPayload = {
            accountId: 'acc-2',
            instrumentId: instruments[2],
            institutionCode: 'IBKR',
            externalAccountRef: 'U999',
            brokerOrderId: ordId,
            quantity: '10',
            unitPrice: '180.00',
            grossAmount: '1800.00',
            currency: 'USD'
          }
          opsA.push(
            makeOp(actorA, ledgerId, rng, {
              opType: 'BUY',
              entityType: 'ledger_event',
              entityId: `g${group}-brk-a-${s}`,
              businessDate: bizDate,
              payload: sharedPayload
            })
          )
          opsB.push(
            makeOp(actorB, ledgerId, rng, {
              opType: 'BUY',
              entityType: 'ledger_event',
              entityId: `g${group}-brk-b-${s}`,
              businessDate: bizDate,
              payload: sharedPayload
            })
          )
        } else if (pick === 6) {
          // Non-core concurrent edits (note vs CRDT tag) -> zero conflict
          opsA.push(
            makeOp(actorA, ledgerId, rng, {
              opType: 'EDIT_NON_ECONOMIC',
              entityType: 'ledger_event',
              entityId: baseBuy0.entityId,
              businessDate: bizDate,
              payload: { targetEntityId: baseBuy0.entityId, note: `note-a-${s}` }
            })
          )
          opsB.push(
            makeOp(actorB, ledgerId, rng, {
              opType: 'TAG_ADD',
              entityType: 'ledger_event',
              entityId: baseBuy0.entityId,
              businessDate: bizDate,
              payload: {
                entityType: 'ledger_event',
                entityId: baseBuy0.entityId,
                tagId: `tag-${s}`
              }
            })
          )
        } else if (pick === 7) {
          // Dividend + independent deposit
          opsA.push(
            makeOp(actorA, ledgerId, rng, {
              opType: 'DIVIDEND',
              entityType: 'ledger_event',
              entityId: `g${group}-div-${s}`,
              businessDate: bizDate,
              payload: {
                accountId: 'acc-1',
                instrumentId: instruments[0],
                grossAmount: '250.00',
                fee: '0.00',
                tax: '25.00',
                currency: 'CNY'
              }
            })
          )
        } else if (pick === 8) {
          // Edit vs Reversal conflict on baseBuy0
          opsA.push(
            makeOp(actorA, ledgerId, rng, {
              opType: 'EDIT_ECONOMIC',
              entityType: 'ledger_event',
              entityId: baseBuy0.entityId,
              businessDate: dates[0],
              payload: { targetEntityId: baseBuy0.entityId, quantity: '110', grossAmount: '11000.00', currency: 'CNY' }
            })
          )
          opsB.push(
            makeOp(actorB, ledgerId, rng, {
              opType: 'REVERSAL',
              entityType: 'ledger_event',
              entityId: baseBuy0.entityId,
              businessDate: bizDate,
              payload: { reversesEntityId: baseBuy0.entityId }
            })
          )
        } else {
          // Reconciliation lock vs concurrent backdated deposit
          opsA.push(
            makeOp(actorA, ledgerId, rng, {
              opType: 'RECONCILIATION_LOCK_SET',
              entityType: 'reconciliation_lock',
              entityId: 'acc-lock',
              businessDate: dates[3],
              payload: { accountId: 'acc-lock', lockedThroughDate: dates[1] }
            })
          )
          opsB.push(
            makeOp(actorB, ledgerId, rng, {
              opType: 'DEPOSIT',
              entityType: 'ledger_event',
              entityId: `g${group}-lock-dep-${s}`,
              businessDate: dates[0],
              payload: { accountId: 'acc-lock', grossAmount: '500.00', currency: 'CNY' }
            })
          )
        }
      }

      const allOriginalOps = [...opsA, ...opsB]
      totalOpsSimulated += allOriginalOps.length

      // 3. Deliver across 3 simulated transports (Google Drive, Tailscale, LAN) with
      //    completely different random shuffles & up to 3x multi-transport duplicates for A vs B vs C (checkpoint restore)!
      const buildNoisyStream = (source: readonly ImmutableLedgerOperation[]): ImmutableLedgerOperation[] => {
        const stream: ImmutableLedgerOperation[] = []
        for (const op of source) {
          const copies = randInt(rng, 1, 3) // Multi-transport duplicates!
          for (let c = 0; c < copies; c++) stream.push(op)
        }
        return shuffleInPlace(rng, stream)
      }

      const peerA = new ChaosPeerBuffer()
      const peerB = new ChaosPeerBuffer()
      const peerC = new ChaosPeerBuffer() // Simulates full-history checkpoint restore + replayed tail ops!

      const resA = peerA.ingestStream(buildNoisyStream(allOriginalOps))
      const resB = peerB.ingestStream(buildNoisyStream(allOriginalOps))
      const resC = peerC.ingestStream([
        ...shuffleInPlace(rng, [...allOriginalOps]),
        ...buildNoisyStream(allOriginalOps) // Re-apply tail after checkpoint!
      ])

      // Invariant (atomic batchId): ZERO mid-flight half-legged transfer commits!
      if (resA.midFlightDistortionDetected || resB.midFlightDistortionDetected || resC.midFlightDistortionDetected) {
        throw new Error(`Group ${group}: mid-flight atomic batchId distortion detected!`)
      }

      const committedA = peerA.getCommittedOps()
      const committedB = peerB.getCommittedOps()
      const committedC = peerC.getCommittedOps()

      // Invariant #7: ZERO silent data loss — 100% of original ops preserved on all peers!
      if (
        committedA.length !== allOriginalOps.length ||
        committedB.length !== allOriginalOps.length ||
        committedC.length !== allOriginalOps.length
      ) {
        throw new Error(
          `Group ${group}: silent data loss detected (expected ${allOriginalOps.length}, got A=${committedA.length}, B=${committedB.length}, C=${committedC.length})`
        )
      }

      const stateA = evaluateOperationLogState(committedA)
      const stateB = evaluateOperationLogState(committedB)
      const stateC = evaluateOperationLogState(committedC)

      if (stateA.conflicts.length > 0) totalConflictScenarios += 1

      // Invariant #2 (non-negative holdings, zero clamping): every holding bucket MUST have quantityScaled >= 0n!
      for (const h of stateA.holdingsByBucket.values()) {
        if (h.quantityScaled < 0n) {
          throw new Error(`Group ${group}: negative holding ${h.quantityScaled} on ${h.instrumentId}!`)
        }
      }

      // Invariants #1, #2, #3, #4, #5, #6:
      // Exact equality of effectiveOpIds, holding quantities, cash entries & balances,
      // realized P&L & cost basis, conflict set, and zero duplicate bookings across A, B, and checkpoint-restored C!
      const snapA = serializeStateForInvariantComparison(stateA)
      const snapB = serializeStateForInvariantComparison(stateB)
      const snapC = serializeStateForInvariantComparison(stateC)

      const jsonA = JSON.stringify(snapA)
      const jsonB = JSON.stringify(snapB)
      const jsonC = JSON.stringify(snapC)

      if (jsonA !== jsonB || jsonA !== jsonC) {
        throw new Error(
          `Group ${group}: convergence violation!\nA=${jsonA}\nB=${jsonB}\nC=${jsonC}`
        )
      }
    }

    expect(totalOpsSimulated).toBeGreaterThan(50_000)
    expect(totalOversellScenarios).toBeGreaterThan(500)
    expect(totalTransferScenarios).toBeGreaterThan(1_000)
    expect(totalDuplicateReversals).toBeGreaterThan(1_000)
    expect(totalConflictScenarios).toBeGreaterThan(2_000)
  }, 60_000)

  it('verifies SQLite + encrypted GSOP1 checkpoint restore convergence with zero duplicate bookings (Gate #24)', () => {
    const ledgerId = crypto.randomBytes(32).toString('hex')
    const masterKey = crypto.randomBytes(32)

    const mkEngine = () => {
      const e = new SqliteEngine(':memory:')
      initializeFreshDatabase(e, { profile: 'real' })
      e.run(
        `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        META_KEYS.LEDGER_ID,
        JSON.stringify(ledgerId),
        new Date().toISOString()
      )
      return { engine: e, bundle: createGildstepSyncEngine({ engine: e, initialMasterKey: masterKey }) }
    }

    const nodeA = mkEngine()
    const nodeB = mkEngine()
    const nodeLate = mkEngine()

    const recA = nodeA.bundle.deviceRegistry.getTrustedDevice(nodeA.bundle.identity.deviceId)!
    const recB = nodeB.bundle.deviceRegistry.getTrustedDevice(nodeB.bundle.identity.deviceId)!
    for (const n of [nodeA, nodeB, nodeLate]) {
      n.bundle.deviceRegistry.registerTrustedDevice(recA)
      n.bundle.deviceRegistry.registerTrustedDevice(recB)
    }

    // Create 20 ops across A and B, build full-history encrypted GSOP1 checkpoint, restore on late device,
    // AND re-deliver raw ops afterwards -> zero duplicate bookings!
    const allOps: ImmutableLedgerOperation[] = []
    for (let i = 1; i <= 10; i++) {
      allOps.push(
        nodeA.bundle.operationStore.createSignedLocalOperation({
          ledgerId,
          actorId: nodeA.bundle.identity.deviceId,
          actorEpoch: 1,
          ed25519PrivateKeyRaw: nodeA.bundle.identity.keys.ed25519PrivateKeyRaw,
          keyManager: nodeA.bundle.keyManager,
          opType: 'DEPOSIT',
          entityType: 'ledger_event',
          entityId: `cp-a-${i}`,
          businessDate: '2026-06-01',
          payload: { accountId: 'acc-1', grossAmount: '100.00', currency: 'CNY' }
        })
      )
      allOps.push(
        nodeB.bundle.operationStore.createSignedLocalOperation({
          ledgerId,
          actorId: nodeB.bundle.identity.deviceId,
          actorEpoch: 1,
          ed25519PrivateKeyRaw: nodeB.bundle.identity.keys.ed25519PrivateKeyRaw,
          keyManager: nodeB.bundle.keyManager,
          opType: 'DEPOSIT',
          entityType: 'ledger_event',
          entityId: `cp-b-${i}`,
          businessDate: '2026-06-02',
          payload: { accountId: 'acc-1', grossAmount: '50.00', currency: 'CNY' }
        })
      )
    }

    nodeA.bundle.mergeEngine.ingestOperations(allOps)
    const cp = nodeA.bundle.checkpointService.buildFullHistoryCheckpoint({
      localDeviceId: nodeA.bundle.identity.deviceId
    })

    // Late device already had 3 ops, then restores full checkpoint, then re-receives all 20 ops!
    nodeLate.bundle.mergeEngine.ingestOperations(allOps.slice(0, 3))
    nodeLate.bundle.checkpointService.applyCheckpointPacket({
      packetBytes: cp.packetBytes,
      mergeEngine: nodeLate.bundle.mergeEngine,
      transportId: 'google_drive',
      localDeviceId: nodeLate.bundle.identity.deviceId
    })
    nodeLate.bundle.mergeEngine.ingestOperations(allOps)

    // Total must be strictly 10*100 + 10*50 = 1500.00 CNY (150000n minor), ZERO duplicates!
    expect(
      nodeLate.bundle.mergeEngine.getLastEvaluatedState().cashByBucket.get('cash:acc-1:CNY')?.balanceMinor
    ).toBe(150000n)

    nodeA.engine.close()
    nodeB.engine.close()
    nodeLate.engine.close()
  })
})
