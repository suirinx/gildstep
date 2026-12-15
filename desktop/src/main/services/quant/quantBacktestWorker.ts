// Worker-thread offloader for Cost-Aware Quant Backtest (v1.0.0).
//
// Keeps the Electron main process event loop responsive for large multi-series backtests
// while preserving bit-for-bit deterministic parity with `runCostAwareBacktestPure`.
// Falls back cleanly to microtask sync execution for small inputs (< 400 bars),
// unbuilt TypeScript test environments, or worker startup failures, and always
// terminates hung workers on timeout.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import type { AppLocale } from '../../../shared/i18n/types'
import { getAppLocale } from '../../../shared/i18n/locale'
import {
  runCostAwareBacktestPure,
  runCustomStrategyBacktestPure,
  type CustomStrategyBacktestInput,
  type CustomStrategyBacktestResult,
  type RunCostAwareBacktestInput
} from '../../../shared/engine/quantLab'
import type {
  OhlcvBarRecord,
  QuantBacktestRequest,
  QuantBacktestResult
} from '../../../shared/types/domain'

export const BACKTEST_WORKER_MIN_BARS = 400
/** Custom strategy backtests offload to worker_threads strictly when `bars.length > 400` (i.e. >= 401). */
export const CUSTOM_BACKTEST_WORKER_MIN_BARS = 401
export const DEFAULT_BACKTEST_WORKER_TIMEOUT_MS = 15_000

const WORKER_PAYLOAD_TAG = 'gildstep_quant_backtest_worker_v1' as const
const CUSTOM_WORKER_PAYLOAD_TAG = 'gildstep_quant_custom_backtest_worker_v1' as const
const COMPILED_WORKER_CANDIDATES = [
  'quant-backtest-worker.js',
  'quant-backtest-worker.cjs',
  'quant-backtest-worker.mjs',
  'quantBacktestWorker.js',
  'quantBacktestWorker.cjs',
  'quantBacktestWorker.mjs'
] as const

export type BacktestExecutionMode = 'sync' | 'worker' | 'worker_fallback'
export type CustomBacktestWorkerExecutionMode = 'worker' | 'inline'

export interface RunCostAwareBacktestWorkerOptions {
  timeoutMs?: number
  forceSyncFallback?: boolean
  /** Optional compiled worker script path override (primarily for integration / testing). */
  workerScriptPath?: string
  /** Optional minimum bar count threshold before offloading to a worker thread (default 400). */
  minBarsForWorker?: number
  /** Optional observability hook invoked with the actual execution path used. */
  onExecutionMode?: (mode: BacktestExecutionMode) => void
}

export interface RunCustomStrategyBacktestWorkerOptions {
  timeoutMs?: number
  forceInlineFallback?: boolean
  forceSyncFallback?: boolean
  /** Optional compiled worker script path override (primarily for integration / testing). */
  workerScriptPath?: string
  /** Optional minimum bar count threshold before offloading to a worker thread (default 401, i.e. > 400). */
  minBarsForWorker?: number
  /** Optional observability hook invoked with the actual execution path used (`'worker' | 'inline'`). */
  onExecutionMode?: (mode: CustomBacktestWorkerExecutionMode) => void
}

export interface CustomStrategyBacktestWorkerPayload {
  readonly __tag: typeof CUSTOM_WORKER_PAYLOAD_TAG
  readonly input: CustomStrategyBacktestInput
}

export type CustomStrategyBacktestWorkerResponse =
  | { readonly ok: true; readonly result: CustomStrategyBacktestResult }
  | { readonly ok: false; readonly error: string }

export interface QuantBacktestWorkerPayload {
  readonly __tag: typeof WORKER_PAYLOAD_TAG
  readonly request: QuantBacktestRequest
  readonly seriesEntries: ReadonlyArray<readonly [string, readonly OhlcvBarRecord[]]>
  readonly benchmarkBars: readonly OhlcvBarRecord[] | null
  readonly locale: AppLocale
  readonly nowIso: string
}

export type QuantBacktestWorkerResponse =
  | { readonly ok: true; readonly result: QuantBacktestResult }
  | { readonly ok: false; readonly error: string }

function isQuantBacktestWorkerPayload(value: unknown): value is QuantBacktestWorkerPayload {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return (
    candidate.__tag === WORKER_PAYLOAD_TAG &&
    typeof candidate.request === 'object' &&
    candidate.request !== null &&
    Array.isArray(candidate.seriesEntries) &&
    typeof candidate.nowIso === 'string'
  )
}

function isCustomStrategyBacktestWorkerPayload(
  value: unknown
): value is CustomStrategyBacktestWorkerPayload {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  if (candidate.__tag !== CUSTOM_WORKER_PAYLOAD_TAG) return false
  const input = candidate.input as Record<string, unknown> | undefined
  return (
    typeof input === 'object' &&
    input !== null &&
    typeof input.strategy === 'object' &&
    input.strategy !== null &&
    Array.isArray(input.bars) &&
    typeof input.symbol === 'string' &&
    typeof input.market === 'string'
  )
}

function resolveCurrentDir(): string {
  if (typeof __dirname === 'string' && __dirname.length > 0) {
    return __dirname
  }
  try {
    return path.dirname(fileURLToPath(import.meta.url))
  } catch {
    return process.cwd()
  }
}

/** Counts total OHLCV bars across all series in the backtest input. */
export function countBacktestSeriesBars(
  seriesByKey: ReadonlyMap<string, readonly OhlcvBarRecord[]>
): number {
  let total = 0
  for (const bars of seriesByKey.values()) {
    total += bars.length
  }
  return total
}

/**
 * Locates a compiled JavaScript worker entrypoint if available.
 * Never returns `.ts` source files or the main Electron `index.js` entry.
 */
export function resolveCompiledBacktestWorkerPath(explicitPath?: string): string | null {
  if (typeof explicitPath === 'string' && explicitPath.trim().length > 0) {
    return explicitPath.trim()
  }
  const currentDir = resolveCurrentDir()
  for (const fileName of COMPILED_WORKER_CANDIDATES) {
    const candidate = path.join(currentDir, fileName)
    try {
      if (fs.statSync(candidate).isFile()) {
        return candidate
      }
    } catch {
      // candidate not present
    }
  }
  return null
}

function normalizeBacktestInput(args: RunCostAwareBacktestInput): {
  normalized: RunCostAwareBacktestInput
  payload: QuantBacktestWorkerPayload
} {
  const locale: AppLocale = args.locale ?? getAppLocale()
  const nowIso = args.nowIso ?? new Date().toISOString()
  const seriesEntries = Array.from(args.seriesByKey.entries()).map(
    ([key, bars]) => [key, Array.from(bars)] as const
  )
  const benchmarkBars = args.benchmarkBars ? Array.from(args.benchmarkBars) : null

  return {
    normalized: {
      request: args.request,
      seriesByKey: args.seriesByKey,
      benchmarkBars: args.benchmarkBars ?? null,
      locale,
      nowIso
    },
    payload: {
      __tag: WORKER_PAYLOAD_TAG,
      request: args.request,
      seriesEntries,
      benchmarkBars,
      locale,
      nowIso
    }
  }
}

function runSyncInMicrotask(input: RunCostAwareBacktestInput): Promise<QuantBacktestResult> {
  return Promise.resolve().then(() => runCostAwareBacktestPure(input))
}

/**
 * Executes `runCostAwareBacktestPure` off the main thread via Node `worker_threads`
 * when a compiled worker script is available and the dataset meets the bar threshold.
 *
 * Guarantees:
 * - Bit-for-bit identical output to `runCostAwareBacktestPure` (locale & `nowIso` captured up front).
 * - Sync microtask execution when `forceSyncFallback` is true, total bars < 400, or running unbuilt TS.
 * - Strict timeout guard (`DEFAULT_BACKTEST_WORKER_TIMEOUT_MS = 15_000ms`) that terminates the worker.
 * - Automatic graceful fallback to `runCostAwareBacktestPure` if worker startup fails.
 */
export function runCostAwareBacktestWithWorker(
  args: RunCostAwareBacktestInput,
  options?: RunCostAwareBacktestWorkerOptions
): Promise<QuantBacktestResult> {
  const { normalized, payload } = normalizeBacktestInput(args)
  const minBars =
    typeof options?.minBarsForWorker === 'number' &&
    Number.isFinite(options.minBarsForWorker) &&
    options.minBarsForWorker >= 0
      ? Math.trunc(options.minBarsForWorker)
      : BACKTEST_WORKER_MIN_BARS

  const totalBars = countBacktestSeriesBars(args.seriesByKey)
  if (options?.forceSyncFallback === true || totalBars < minBars) {
    options?.onExecutionMode?.('sync')
    return runSyncInMicrotask(normalized)
  }

  const workerPath = resolveCompiledBacktestWorkerPath(options?.workerScriptPath)
  if (!workerPath) {
    options?.onExecutionMode?.('sync')
    return runSyncInMicrotask(normalized)
  }

  const timeoutMs =
    typeof options?.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.trunc(options.timeoutMs)
      : DEFAULT_BACKTEST_WORKER_TIMEOUT_MS

  return new Promise<QuantBacktestResult>((resolve, reject) => {
    let settled = false
    let worker: Worker | null = null
    let timer: NodeJS.Timeout | null = null

    const clearTimer = (): void => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }

    const terminateWorkerSafe = async (): Promise<void> => {
      if (!worker) return
      const activeWorker = worker
      worker = null
      try {
        await Promise.race([
          activeWorker.terminate().catch(() => undefined),
          new Promise<void>((r) => setTimeout(r, 1_000))
        ])
      } catch {
        // ignore termination errors
      }
    }

    const fallbackToSync = (): void => {
      if (settled) return
      settled = true
      clearTimer()
      options?.onExecutionMode?.('worker_fallback')
      void terminateWorkerSafe().finally(() => {
        try {
          resolve(runCostAwareBacktestPure(normalized))
        } catch (err) {
          reject(err)
        }
      })
    }

    try {
      worker = new Worker(workerPath, {
        eval: false,
        workerData: payload
      })
    } catch {
      fallbackToSync()
      return
    }

    timer = setTimeout(() => {
      if (settled) return
      settled = true
      clearTimer()
      void terminateWorkerSafe().finally(() => {
        reject(new Error(`Quant backtest worker timed out after ${timeoutMs}ms`))
      })
    }, timeoutMs)

    worker.once('message', (msg: QuantBacktestWorkerResponse) => {
      if (settled) return
      if (msg && typeof msg === 'object' && msg.ok === true && msg.result) {
        settled = true
        clearTimer()
        options?.onExecutionMode?.('worker')
        void terminateWorkerSafe().finally(() => {
          resolve(msg.result)
        })
        return
      }
      fallbackToSync()
    })

    worker.once('error', () => {
      fallbackToSync()
    })

    worker.once('exit', () => {
      if (!settled) {
        fallbackToSync()
      }
    })
  })
}

function normalizeCustomBacktestInput(args: CustomStrategyBacktestInput): {
  normalized: CustomStrategyBacktestInput
  payload: CustomStrategyBacktestWorkerPayload
} {
  const locale: AppLocale = args.locale ?? getAppLocale()
  const nowIso = args.nowIso ?? new Date().toISOString()
  const normalized: CustomStrategyBacktestInput = {
    ...args,
    bars: Array.from(args.bars),
    benchmarkBars: args.benchmarkBars ? Array.from(args.benchmarkBars) : null,
    pointInTimeFundamentals: args.pointInTimeFundamentals
      ? Array.from(args.pointInTimeFundamentals)
      : null,
    locale,
    nowIso
  }
  return {
    normalized,
    payload: {
      __tag: CUSTOM_WORKER_PAYLOAD_TAG,
      input: normalized
    }
  }
}

function attachCustomWorkerExecutionMeta(
  result: CustomStrategyBacktestResult,
  executionMode: CustomBacktestWorkerExecutionMode,
  fallbackUsed: boolean
): CustomStrategyBacktestResult {
  return {
    ...result,
    computeExecutionMode: executionMode,
    workerExecution: {
      executionMode,
      fallbackUsed
    }
  }
}

function runCustomInlineInMicrotask(
  input: CustomStrategyBacktestInput,
  fallbackUsed: boolean
): Promise<CustomStrategyBacktestResult> {
  return Promise.resolve().then(() =>
    attachCustomWorkerExecutionMeta(runCustomStrategyBacktestPure(input), 'inline', fallbackUsed)
  )
}

/**
 * Executes `runCustomStrategyBacktestPure` off the main thread via Node `worker_threads`
 * (`quant-backtest-worker.js`) when a compiled worker script is available and `bars.length > 400`.
 *
 * Records `computeExecutionMode: 'worker' | 'inline'` and `workerExecution.executionMode: 'worker' | 'inline'`
 * on the returned result, preserving bit-for-bit deterministic parity with `runCustomStrategyBacktestPure`
 * and graceful fallback on startup failures.
 */
export function runCustomStrategyBacktestWithWorker(
  args: CustomStrategyBacktestInput,
  options?: RunCustomStrategyBacktestWorkerOptions
): Promise<CustomStrategyBacktestResult> {
  const { normalized, payload } = normalizeCustomBacktestInput(args)
  const minBars =
    typeof options?.minBarsForWorker === 'number' &&
    Number.isFinite(options.minBarsForWorker) &&
    options.minBarsForWorker >= 0
      ? Math.trunc(options.minBarsForWorker)
      : CUSTOM_BACKTEST_WORKER_MIN_BARS

  const forceInline = options?.forceInlineFallback === true || options?.forceSyncFallback === true
  if (forceInline || normalized.bars.length < minBars) {
    options?.onExecutionMode?.('inline')
    return runCustomInlineInMicrotask(normalized, false)
  }

  const workerPath = resolveCompiledBacktestWorkerPath(options?.workerScriptPath)
  if (!workerPath) {
    options?.onExecutionMode?.('inline')
    return runCustomInlineInMicrotask(normalized, false)
  }

  const timeoutMs =
    typeof options?.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.trunc(options.timeoutMs)
      : DEFAULT_BACKTEST_WORKER_TIMEOUT_MS

  return new Promise<CustomStrategyBacktestResult>((resolve, reject) => {
    let settled = false
    let worker: Worker | null = null
    let timer: NodeJS.Timeout | null = null

    const clearTimer = (): void => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }

    const terminateWorkerSafe = async (): Promise<void> => {
      if (!worker) return
      const activeWorker = worker
      worker = null
      try {
        await Promise.race([
          activeWorker.terminate().catch(() => undefined),
          new Promise<void>((r) => setTimeout(r, 1_000))
        ])
      } catch {
        // ignore termination errors
      }
    }

    const fallbackToInline = (): void => {
      if (settled) return
      settled = true
      clearTimer()
      options?.onExecutionMode?.('inline')
      void terminateWorkerSafe().finally(() => {
        try {
          resolve(attachCustomWorkerExecutionMeta(runCustomStrategyBacktestPure(normalized), 'inline', true))
        } catch (err) {
          reject(err)
        }
      })
    }

    try {
      worker = new Worker(workerPath, {
        eval: false,
        workerData: payload
      })
    } catch {
      fallbackToInline()
      return
    }

    timer = setTimeout(() => {
      if (settled) return
      settled = true
      clearTimer()
      void terminateWorkerSafe().finally(() => {
        reject(new Error(`Quant custom backtest worker timed out after ${timeoutMs}ms`))
      })
    }, timeoutMs)

    worker.once('message', (msg: CustomStrategyBacktestWorkerResponse) => {
      if (settled) return
      if (msg && typeof msg === 'object' && msg.ok === true && msg.result) {
        settled = true
        clearTimer()
        options?.onExecutionMode?.('worker')
        void terminateWorkerSafe().finally(() => {
          resolve(attachCustomWorkerExecutionMeta(msg.result, 'worker', false))
        })
        return
      }
      fallbackToInline()
    })

    worker.once('error', () => {
      fallbackToInline()
    })

    worker.once('exit', () => {
      if (!settled) {
        fallbackToInline()
      }
    })
  })
}

// Worker thread entrypoint (executed only when this module is spawned via `new Worker(...)`)
if (!isMainThread && parentPort) {
  if (isQuantBacktestWorkerPayload(workerData)) {
    try {
      const input: RunCostAwareBacktestInput = {
        request: workerData.request,
        seriesByKey: new Map(workerData.seriesEntries),
        benchmarkBars: workerData.benchmarkBars,
        locale: workerData.locale,
        nowIso: workerData.nowIso
      }
      const result = runCostAwareBacktestPure(input)
      parentPort.postMessage({ ok: true, result } satisfies QuantBacktestWorkerResponse)
    } catch (err) {
      parentPort.postMessage({
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      } satisfies QuantBacktestWorkerResponse)
    }
  } else if (isCustomStrategyBacktestWorkerPayload(workerData)) {
    try {
      const result = runCustomStrategyBacktestPure(workerData.input)
      parentPort.postMessage({ ok: true, result } satisfies CustomStrategyBacktestWorkerResponse)
    } catch (err) {
      parentPort.postMessage({
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      } satisfies CustomStrategyBacktestWorkerResponse)
    }
  }
}
