/**
 * Windows Performance Optimization — Main-Process Worker Offload & Incremental Recalc Helpers (Task 18):
 *
 * Offloads heavy historical Return Attribution Waterfall & Point-in-Time Time Machine replay
 * onto a Node `worker_threads` worker when executing large ledger batches, keeping the Electron
 * UI & main IPC loop completely smooth. Provides deterministic inline fallback for lightweight
 * workloads or sandboxed test environments without a precompiled worker JS file.
 */
import { Worker } from 'node:worker_threads'

export interface AttributionHoldingInput {
  symbol: string
  marketValueBaseMinor: number
  costBasisBaseMinor: number
  realizedPnlBaseMinor: number
  dividendBaseMinor: number
  feeAndTaxBaseMinor: number
  fxImpactBaseMinor: number
}

export interface AttributionWaterfallResult {
  totalMarketValueBaseMinor: number
  totalCostBasisBaseMinor: number
  priceGainBaseMinor: number
  realizedPnlBaseMinor: number
  dividendBaseMinor: number
  fxImpactBaseMinor: number
  feeAndTaxBaseMinor: number
  netTotalGainBaseMinor: number
  computedVia: 'worker_thread' | 'inline'
  durationMs: number
}

export interface TimeMachineLedgerEntryInput {
  businessDate: string
  accountId: string
  assetId: string | null
  cashDeltaMinor: number
  qtyDeltaScaled: number
}

export interface TimeMachineReplayResult {
  asOfDate: string
  includedEvents: number
  cashByAccountMinor: Record<string, number>
  qtyByAssetScaled: Record<string, number>
  computedVia: 'worker_thread' | 'inline'
  durationMs: number
}

/**
 * Computes the incremental recalculation start date when a historical entry is inserted/edited.
 * Never recomputes the full ledger history before `min(modifiedDates)`.
 */
export function computeIncrementalRecalcStartDate(
  modifiedBusinessDates: readonly string[],
  existingEarliestDirtyDate?: string | null
): string | null {
  const candidates: string[] = []
  for (const d of modifiedBusinessDates) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
      candidates.push(d)
    }
  }
  if (existingEarliestDirtyDate && /^\d{4}-\d{2}-\d{2}$/.test(existingEarliestDirtyDate)) {
    candidates.push(existingEarliestDirtyDate)
  }
  if (candidates.length === 0) return null
  candidates.sort()
  return candidates[0]
}

export function computeAttributionWaterfallSync(
  holdings: readonly AttributionHoldingInput[]
): Omit<AttributionWaterfallResult, 'computedVia' | 'durationMs'> {
  let totalMarketValueBaseMinor = 0
  let totalCostBasisBaseMinor = 0
  let realizedPnlBaseMinor = 0
  let dividendBaseMinor = 0
  let fxImpactBaseMinor = 0
  let feeAndTaxBaseMinor = 0

  for (const item of holdings) {
    totalMarketValueBaseMinor += Math.round(item.marketValueBaseMinor)
    totalCostBasisBaseMinor += Math.round(item.costBasisBaseMinor)
    realizedPnlBaseMinor += Math.round(item.realizedPnlBaseMinor)
    dividendBaseMinor += Math.round(item.dividendBaseMinor)
    fxImpactBaseMinor += Math.round(item.fxImpactBaseMinor)
    feeAndTaxBaseMinor += Math.round(item.feeAndTaxBaseMinor)
  }

  const unrealizedRaw = totalMarketValueBaseMinor - totalCostBasisBaseMinor
  const priceGainBaseMinor = unrealizedRaw - fxImpactBaseMinor
  const netTotalGainBaseMinor =
    priceGainBaseMinor +
    realizedPnlBaseMinor +
    dividendBaseMinor +
    fxImpactBaseMinor -
    feeAndTaxBaseMinor

  return {
    totalMarketValueBaseMinor,
    totalCostBasisBaseMinor,
    priceGainBaseMinor,
    realizedPnlBaseMinor,
    dividendBaseMinor,
    fxImpactBaseMinor,
    feeAndTaxBaseMinor,
    netTotalGainBaseMinor
  }
}

export function replayTimeMachineSync(
  entries: readonly TimeMachineLedgerEntryInput[],
  asOfDate: string
): Omit<TimeMachineReplayResult, 'computedVia' | 'durationMs'> {
  const cashByAccountMinor: Record<string, number> = {}
  const qtyByAssetScaled: Record<string, number> = {}
  let includedEvents = 0

  for (const row of entries) {
    if (row.businessDate > asOfDate) continue
    includedEvents += 1
    cashByAccountMinor[row.accountId] =
      (cashByAccountMinor[row.accountId] ?? 0) + Math.round(row.cashDeltaMinor)
    if (row.assetId) {
      qtyByAssetScaled[row.assetId] =
        (qtyByAssetScaled[row.assetId] ?? 0) + Math.round(row.qtyDeltaScaled)
    }
  }

  return {
    asOfDate,
    includedEvents,
    cashByAccountMinor,
    qtyByAssetScaled
  }
}

const INLINE_WORKER_SCRIPT = `
const { parentPort, workerData } = require('node:worker_threads');
if (workerData.task === 'attribution') {
  let totalMarketValueBaseMinor = 0;
  let totalCostBasisBaseMinor = 0;
  let realizedPnlBaseMinor = 0;
  let dividendBaseMinor = 0;
  let fxImpactBaseMinor = 0;
  let feeAndTaxBaseMinor = 0;
  for (const item of workerData.holdings) {
    totalMarketValueBaseMinor += Math.round(item.marketValueBaseMinor);
    totalCostBasisBaseMinor += Math.round(item.costBasisBaseMinor);
    realizedPnlBaseMinor += Math.round(item.realizedPnlBaseMinor);
    dividendBaseMinor += Math.round(item.dividendBaseMinor);
    fxImpactBaseMinor += Math.round(item.fxImpactBaseMinor);
    feeAndTaxBaseMinor += Math.round(item.feeAndTaxBaseMinor);
  }
  const unrealizedRaw = totalMarketValueBaseMinor - totalCostBasisBaseMinor;
  const priceGainBaseMinor = unrealizedRaw - fxImpactBaseMinor;
  const netTotalGainBaseMinor =
    priceGainBaseMinor + realizedPnlBaseMinor + dividendBaseMinor + fxImpactBaseMinor - feeAndTaxBaseMinor;
  parentPort.postMessage({
    totalMarketValueBaseMinor,
    totalCostBasisBaseMinor,
    priceGainBaseMinor,
    realizedPnlBaseMinor,
    dividendBaseMinor,
    fxImpactBaseMinor,
    feeAndTaxBaseMinor,
    netTotalGainBaseMinor
  });
} else if (workerData.task === 'time_machine') {
  const cashByAccountMinor = {};
  const qtyByAssetScaled = {};
  let includedEvents = 0;
  const asOfDate = workerData.asOfDate;
  for (const row of workerData.entries) {
    if (row.businessDate > asOfDate) continue;
    includedEvents += 1;
    cashByAccountMinor[row.accountId] =
      (cashByAccountMinor[row.accountId] || 0) + Math.round(row.cashDeltaMinor);
    if (row.assetId) {
      qtyByAssetScaled[row.assetId] =
        (qtyByAssetScaled[row.assetId] || 0) + Math.round(row.qtyDeltaScaled);
    }
  }
  parentPort.postMessage({
    asOfDate,
    includedEvents,
    cashByAccountMinor,
    qtyByAssetScaled
  });
}
`

function runInWorkerThread<T>(workerData: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const worker = new Worker(INLINE_WORKER_SCRIPT, {
      eval: true,
      workerData
    })
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      void worker.terminate()
      reject(new Error('ANALYTICS_WORKER_TIMEOUT'))
    }, timeoutMs)

    worker.once('message', (msg: T) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate()
      resolve(msg)
    })

    worker.once('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate()
      reject(err)
    })

    worker.once('exit', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code !== 0) {
        reject(new Error(`ANALYTICS_WORKER_EXIT_${code}`))
      }
    })
  })
}

export async function runAttributionWaterfallOffload(
  holdings: readonly AttributionHoldingInput[],
  options?: { forceWorker?: boolean; workerThreshold?: number }
): Promise<AttributionWaterfallResult> {
  const startedAt = Date.now()
  const threshold = options?.workerThreshold ?? 500
  const useWorker = options?.forceWorker === true || holdings.length >= threshold

  if (useWorker) {
    try {
      const result = await runInWorkerThread<
        Omit<AttributionWaterfallResult, 'computedVia' | 'durationMs'>
      >({
        task: 'attribution',
        holdings
      })
      return {
        ...result,
        computedVia: 'worker_thread',
        durationMs: Math.max(0, Date.now() - startedAt)
      }
    } catch {
      // Fallback cleanly to deterministic inline computation if worker creation is restricted.
    }
  }

  return {
    ...computeAttributionWaterfallSync(holdings),
    computedVia: 'inline',
    durationMs: Math.max(0, Date.now() - startedAt)
  }
}

export async function runTimeMachineReplayOffload(
  entries: readonly TimeMachineLedgerEntryInput[],
  asOfDate: string,
  options?: { forceWorker?: boolean; workerThreshold?: number }
): Promise<TimeMachineReplayResult> {
  const startedAt = Date.now()
  const threshold = options?.workerThreshold ?? 2_000
  const useWorker = options?.forceWorker === true || entries.length >= threshold

  if (useWorker) {
    try {
      const result = await runInWorkerThread<
        Omit<TimeMachineReplayResult, 'computedVia' | 'durationMs'>
      >({
        task: 'time_machine',
        entries,
        asOfDate
      })
      return {
        ...result,
        computedVia: 'worker_thread',
        durationMs: Math.max(0, Date.now() - startedAt)
      }
    } catch {
      // Deterministic inline fallback
    }
  }

  return {
    ...replayTimeMachineSync(entries, asOfDate),
    computedVia: 'inline',
    durationMs: Math.max(0, Date.now() - startedAt)
  }
}
