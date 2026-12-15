import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { build as viteBuild } from 'vite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { localizeBenchmark } from '../../src/shared/engine/analytics'
import { PRICE_SCALE } from '../../src/shared/engine/money'
import {
  runCostAwareBacktestPure,
  type RunCostAwareBacktestInput
} from '../../src/shared/engine/quantLab'
import type {
  BenchmarkDefinitionRecord,
  BenchmarkPointRecord,
  OhlcvBarRecord
} from '../../src/shared/types/domain'
import type { RunLocalAgentAnalysisResult } from '../../src/shared/types/ipc'
import { DbEngineError, SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import {
  MAJOR_PULSE_ORDER,
  queryBenchmarkPointsMapForRegime,
  queryBenchmarkPulse
} from '../../src/main/db/repositories/benchmarkPulseHelpers'
import { PortfolioRepository } from '../../src/main/db/repositories/portfolioRepo'
import {
  AGENT_CONFIG_FILE_NAME,
  FOLLOW_UP_ANSWER_MAX_CHARS,
  createLocalAgentService,
  extractFollowUpAnswerText,
  type LocalAgentServiceDeps,
  type PersistAgentResultArgs,
  type SpawnLike
} from '../../src/main/services/agent/localAgentService'
import {
  BACKTEST_WORKER_MIN_BARS,
  countBacktestSeriesBars,
  runCostAwareBacktestWithWorker
} from '../../src/main/services/quant/quantBacktestWorker'

// ---------------------------------------------------------------------------
// Mock spawn harness (mirrors v7-agent.test.ts conventions)
// ---------------------------------------------------------------------------

interface MockSpawnAction {
  stdout?: string
  stderr?: string
  code?: number | null
  error?: Error
  delayMs?: number
  onRun?: (ctx: {
    cmd: string
    args: string[]
    opts: SpawnOptions
    stdinText: string
  }) => void
}

interface RecordedCall {
  cmd: string
  args: string[]
  opts: SpawnOptions
  stdinText: string
}

function makeSpawn(handler: (cmd: string, args: string[], opts: SpawnOptions) => MockSpawnAction) {
  const calls: RecordedCall[] = []
  const impl: SpawnLike = ((cmd: string, args: readonly string[] = [], opts: SpawnOptions = {}) => {
    const child = new EventEmitter() as EventEmitter & {
      stdin: PassThrough
      stdout: PassThrough
      stderr: PassThrough
      pid: number
      exitCode: number | null
      killed: boolean
      kill: () => boolean
    }
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.pid = 51515
    child.exitCode = null
    child.killed = false

    const rec: RecordedCall = { cmd, args: [...args], opts, stdinText: '' }
    calls.push(rec)

    const stdinChunks: Buffer[] = []
    child.stdin.on('data', (c: Buffer) => stdinChunks.push(c))

    let closed = false
    const finish = (code: number | null): void => {
      if (closed) return
      closed = true
      child.exitCode = code
      child.stdout.end()
      child.stderr.end()
      child.emit('close', code, null)
    }
    child.kill = () => {
      child.killed = true
      queueMicrotask(() => finish(null))
      return true
    }

    const action = handler(cmd, [...args], opts)

    const trigger = (): void => {
      rec.stdinText = Buffer.concat(stdinChunks).toString('utf8')
      action.onRun?.({ cmd, args: [...args], opts, stdinText: rec.stdinText })
      if (action.error) {
        child.emit('error', action.error)
        return
      }
      const emit = (): void => {
        if (action.stdout) child.stdout.write(action.stdout)
        if (action.stderr) child.stderr.write(action.stderr)
        finish(action.code ?? 0)
      }
      if (action.delayMs) setTimeout(emit, action.delayMs)
      else queueMicrotask(emit)
    }

    if (opts.stdio && Array.isArray(opts.stdio) && opts.stdio[0] === 'pipe') {
      child.stdin.on('finish', trigger)
    } else {
      queueMicrotask(trigger)
    }

    return child as unknown as ChildProcess
  }) as unknown as SpawnLike

  return { impl, calls }
}

// ---------------------------------------------------------------------------
// Synthetic deterministic OHLCV generator for backtest worker parity tests
// ---------------------------------------------------------------------------

function makeOhlcvBars(
  symbol: string,
  market: OhlcvBarRecord['market'],
  count: number,
  basePrice: number,
  driftPerBar: number,
  waveAmp: number
): OhlcvBarRecord[] {
  const bars: OhlcvBarRecord[] = []
  const startUtc = Date.UTC(2024, 0, 2)
  let dayOffset = 0
  let price = basePrice

  for (let i = 0; i < count; i += 1) {
    // Advance weekday dates deterministically
    let dt = new Date(startUtc + dayOffset * 86_400_000)
    while (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) {
      dayOffset += 1
      dt = new Date(startUtc + dayOffset * 86_400_000)
    }
    const barDate = dt.toISOString().slice(0, 10)
    dayOffset += 1

    const factor = 1 + driftPerBar + Math.sin(i / 7) * waveAmp
    price = Math.max(0.5, price * factor)
    const closeScaled = Math.round(price * PRICE_SCALE)
    const currency = market === 'US' ? 'USD' : market === 'HK' ? 'HKD' : 'CNY'
    bars.push({
      symbol,
      market,
      barDate,
      adjMode: 'qfq',
      openScaled: closeScaled,
      highScaled: Math.round(closeScaled * 1.01),
      lowScaled: Math.round(closeScaled * 0.99),
      closeScaled,
      adjCloseScaled: closeScaled,
      volume: 1_000_000 + i * 1_000,
      turnoverMinor: Math.round(price * 100 * 1_000_000),
      currency,
      source: 'test_synthetic',
      fetchedAt: '2026-12-13T00:00:00.000Z'
    })
  }
  return bars
}

// ---------------------------------------------------------------------------
// 1. LocalAgentService: bindDetectedClaudeCli + runLockedSymbolFollowUp
// ---------------------------------------------------------------------------

describe('localAgentService v1.0.0 extensions', () => {
  let workDir: string
  let securityDir: string
  let tempRootDir: string
  let trustedBinDir: string
  let persistedCalls: PersistAgentResultArgs[]

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-v100-agent-'))
    securityDir = path.join(workDir, 'security')
    tempRootDir = path.join(workDir, 'tmp')
    trustedBinDir = path.join(workDir, 'bin')
    fs.mkdirSync(securityDir, { recursive: true })
    fs.mkdirSync(tempRootDir, { recursive: true })
    fs.mkdirSync(trustedBinDir, { recursive: true })
    persistedCalls = []
  })

  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true })
  })

  function createService(overrides: Partial<LocalAgentServiceDeps> = {}) {
    return createLocalAgentService({
      securityDir,
      tempRootDir,
      platform: 'win32',
      env: {
        PATH: trustedBinDir,
        SystemRoot: 'C:\\Windows',
        SECRET_LEAK_TOKEN: 'super-secret-value-12345'
      },
      now: () => new Date('2026-12-13T08:30:00.000Z'),
      buildPrompt: async () => ({
        combinedPrompt: 'prompt',
        promptHash: 'hash',
        privacyMode: 'privacy_ratio_only',
        asOfDate: '2026-12-13',
        scope: 'net_worth',
        groupScopeKey: 'ALL',
        contextPackSummary: null
      }),
      persistResult: (args) => {
        persistedCalls.push(args)
        return {
          report: {} as RunLocalAgentAnalysisResult['report'],
          signals: [],
          invalidatedSignalIds: [],
          warnings: []
        }
      },
      ...overrides
    })
  }

  it('bindDetectedClaudeCli() binds approved custom CLI when claude is detected and responds to --version', async () => {
    const claudeExePath = path.win32.join(trustedBinDir, 'claude.exe')
    const { impl, calls } = makeSpawn((cmd, args) => {
      if (cmd === claudeExePath && args.includes('--version')) {
        return { code: 0, stdout: '1.0.51 (Claude Code)\n' }
      }
      return { code: 1, stderr: 'unexpected invocation' }
    })

    const svc = createService({
      spawnImpl: impl,
      fileExists: (p) => p.toLowerCase() === claudeExePath.toLowerCase()
    })

    const result = await svc.bindDetectedClaudeCli()

    expect(result.detected).toBe(true)
    expect(result.bound).toBe(true)
    expect(result.label).toBe('Claude Code CLI')
    expect(result.versionText).toBe('1.0.51 (Claude Code)')
    expect(result.config.preferredProvider).toBe('custom_cli')
    expect(result.config.customCliConfigured).toBe(true)
    expect(result.config.customCliLabel).toBe('claude.exe')
    expect(result.config.customCliArgsPreset).toBe('stdin_json')

    // Verify safe subprocess invocation (shell: false, filtered env strips secrets)
    expect(calls).toHaveLength(1)
    expect(calls[0].args).toEqual(['--version'])
    expect(calls[0].opts.shell).toBe(false)
    expect(calls[0].opts.env?.SECRET_LEAK_TOKEN).toBeUndefined()

    // Verify persisted config stores approvedCustomCliPath cleanly
    const persistedJson = JSON.parse(
      fs.readFileSync(path.join(securityDir, AGENT_CONFIG_FILE_NAME), 'utf8')
    ) as { approvedCustomCliPath: string; preferredProvider: string }
    expect(persistedJson.approvedCustomCliPath).toBe(claudeExePath)
    expect(persistedJson.preferredProvider).toBe('custom_cli')
  })

  it('bindDetectedClaudeCli() returns detected=false, bound=false without throwing when claude is absent', async () => {
    const { impl, calls } = makeSpawn(() => ({ code: 1 }))
    const svc = createService({
      spawnImpl: impl,
      fileExists: () => false
    })

    const before = svc.getConfig()
    const result = await svc.bindDetectedClaudeCli()

    expect(result).toEqual({
      detected: false,
      bound: false,
      label: null,
      versionText: null,
      config: before
    })
    expect(calls).toHaveLength(0)
  })

  it('bindDetectedClaudeCli() does not bind or throw when claude --version fails', async () => {
    const claudeExePath = path.win32.join(trustedBinDir, 'claude.exe')
    const { impl } = makeSpawn(() => ({ code: 1, stderr: 'not authenticated' }))
    const svc = createService({
      spawnImpl: impl,
      fileExists: (p) => p.toLowerCase() === claudeExePath.toLowerCase()
    })

    const result = await svc.bindDetectedClaudeCli()
    expect(result.detected).toBe(false)
    expect(result.bound).toBe(false)
    expect(result.label).toBeNull()
    expect(result.versionText).toBeNull()
    expect(svc.getConfig().customCliConfigured).toBe(false)
  })

  it('runLockedSymbolFollowUp() rejects empty symbol or question', async () => {
    const svc = createService({ fileExists: () => false })

    await expect(
      svc.runLockedSymbolFollowUp({
        symbol: '   ',
        market: 'US',
        question: 'Is valuation stretched?',
        promptText: 'prompt',
        privacyMode: 'privacy_ratio_only',
        copyOnly: true
      })
    ).rejects.toThrowError(DbEngineError)

    await expect(
      svc.runLockedSymbolFollowUp({
        symbol: 'AAPL',
        market: 'US',
        question: '',
        promptText: 'prompt',
        privacyMode: 'privacy_ratio_only',
        copyOnly: true
      })
    ).rejects.toThrowError(DbEngineError)
  })

  it('runLockedSymbolFollowUp() returns copy_only immediately when copyOnly is true or provider is manual_paste', async () => {
    const { impl, calls } = makeSpawn(() => ({ code: 0, stdout: 'should never run' }))
    const svc = createService({ spawnImpl: impl, fileExists: () => true })

    const copyRes = await svc.runLockedSymbolFollowUp({
      symbol: '510300',
      market: 'CN_ETF',
      question: 'Key drawdown risk?',
      promptText: 'Locked symbol 510300 prompt body',
      privacyMode: 'privacy_ratio_only',
      provider: 'agy',
      copyOnly: true
    })

    expect(copyRes).toEqual({
      symbol: '510300',
      market: 'CN_ETF',
      question: 'Key drawdown risk?',
      promptText: 'Locked symbol 510300 prompt body',
      answerText: null,
      provider: 'copy_only',
      privacyMode: 'privacy_ratio_only',
      lockedToSymbol: true,
      warnings: [],
      answeredAt: '2026-12-13T08:30:00.000Z'
    })

    const manualRes = await svc.runLockedSymbolFollowUp({
      symbol: 'AAPL',
      market: 'US',
      question: 'Margin trend?',
      promptText: 'Locked AAPL prompt',
      privacyMode: 'full_amounts',
      provider: 'manual_paste'
    })
    expect(manualRes.provider).toBe('copy_only')
    expect(manualRes.answerText).toBeNull()
    expect(manualRes.lockedToSymbol).toBe(true)
    expect(calls).toHaveLength(0)
    expect(persistedCalls).toHaveLength(0)
  })

  it('runLockedSymbolFollowUp() streams agy NDJSON assistant chunks in read-only mode without mutating ledger', async () => {
    const agyExePath = path.win32.join(trustedBinDir, 'agy.exe')
    const ndjsonStdout = [
      JSON.stringify({ event: 'assistant', message: { content: 'Core moat remains strong. ' } }),
      JSON.stringify({
        event: 'assistant',
        message: { content: [{ type: 'text', text: 'Watch gross margin stabilization.' }] }
      })
    ].join('\n')

    const { impl, calls } = makeSpawn(() => ({
      code: 0,
      stdout: `${ndjsonStdout}\n`
    }))

    const svc = createService({
      spawnImpl: impl,
      fileExists: (p) => p.toLowerCase() === agyExePath.toLowerCase()
    })

    const res = await svc.runLockedSymbolFollowUp({
      symbol: 'NVDA',
      market: 'US',
      question: 'What is the key catalyst?',
      promptText: 'Locked NVDA context prompt',
      privacyMode: 'privacy_ratio_only',
      provider: 'agy'
    })

    expect(res.lockedToSymbol).toBe(true)
    expect(res.provider).toBe('agy')
    expect(res.answerText).toBe('Core moat remains strong. Watch gross margin stabilization.')
    expect(res.warnings).toEqual([])
    expect(persistedCalls).toHaveLength(0)

    expect(calls).toHaveLength(1)
    expect(calls[0].opts.shell).toBe(false)
    expect(calls[0].opts.env?.SECRET_LEAK_TOKEN).toBeUndefined()
    expect(calls[0].args).not.toContain('--json-schema')
    expect(calls[0].stdinText).toContain('Locked NVDA context prompt')
  })

  it('runLockedSymbolFollowUp() runs bound Claude CLI plain-text Q&A, enforces 16k cap, and warns gracefully on CLI failure', async () => {
    const claudeExePath = path.win32.join(trustedBinDir, 'claude.exe')
    let mode: 'version' | 'oversized' | 'fail' = 'version'

    const { impl, calls } = makeSpawn((_cmd, args) => {
      if (args.includes('--version')) {
        return { code: 0, stdout: '1.0.51 (Claude Code)\n' }
      }
      if (mode === 'oversized') {
        return { code: 0, stdout: 'A'.repeat(FOLLOW_UP_ANSWER_MAX_CHARS + 500) }
      }
      return {
        code: 2,
        stderr: 'CLI crashed with token sk-ant-api03-1234567890abcdefghijklmnopqrstuvwxyz12345'
      }
    })

    const svc = createService({
      spawnImpl: impl,
      fileExists: (p) => p.toLowerCase() === claudeExePath.toLowerCase()
    })

    const bindRes = await svc.bindDetectedClaudeCli()
    expect(bindRes.bound).toBe(true)

    // Oversized plain-text output should be safely trimmed to 16,000 chars with a warning
    mode = 'oversized'
    const longRes = await svc.runLockedSymbolFollowUp({
      symbol: '510300',
      market: 'CN_ETF',
      question: 'Give full breakdown',
      promptText: 'Locked 510300 prompt',
      privacyMode: 'privacy_ratio_only'
    })
    expect(longRes.provider).toBe('custom_cli')
    expect(longRes.lockedToSymbol).toBe(true)
    expect(longRes.answerText?.length).toBe(FOLLOW_UP_ANSWER_MAX_CHARS)
    expect(longRes.warnings.some((w) => w.includes('16000'))).toBe(true)
    expect(calls[1].args).toEqual(['--print'])
    expect(calls[1].stdinText).toBe('Locked 510300 prompt')

    // Non-zero exit should NOT crash; returns answerText: null + warning with redacted secret
    mode = 'fail'
    const failRes = await svc.runLockedSymbolFollowUp({
      symbol: '510300',
      market: 'CN_ETF',
      question: 'Give risk summary',
      promptText: 'Locked 510300 prompt',
      privacyMode: 'privacy_ratio_only'
    })
    expect(failRes.answerText).toBeNull()
    expect(failRes.lockedToSymbol).toBe(true)
    expect(failRes.warnings.length).toBeGreaterThan(0)
    expect(failRes.warnings[0]).toContain('code 2')
    expect(failRes.warnings[0]).not.toContain('1234567890abcdefghijklmnopqrstuvwxyz')
    expect(persistedCalls).toHaveLength(0)

    // Helper sanity check for plain stdout
    expect(extractFollowUpAnswerText('custom_cli', '  concise answer  ')).toEqual({
      text: 'concise answer',
      isError: false,
      errorText: null
    })
  })
})

// ---------------------------------------------------------------------------
// 2. QuantBacktestWorker: bit-for-bit parity (sync fallback + real worker thread)
// ---------------------------------------------------------------------------

describe('quantBacktestWorker', () => {
  let workerBuildDir: string
  let compiledWorkerPath: string

  beforeAll(async () => {
    workerBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-v100-worker-build-'))
    const entryPath = path.resolve(
      __dirname,
      '../../src/main/services/quant/quantBacktestWorker.ts'
    )
    await viteBuild({
      configFile: false,
      logLevel: 'silent',
      build: {
        outDir: workerBuildDir,
        emptyOutDir: true,
        target: 'node22',
        minify: false,
        lib: {
          entry: entryPath,
          formats: ['cjs'],
          fileName: () => 'quant-backtest-worker.cjs'
        },
        rollupOptions: {
          external: [/^node:/],
          output: {
            entryFileNames: 'quant-backtest-worker.cjs'
          }
        }
      }
    })
    compiledWorkerPath = path.join(workerBuildDir, 'quant-backtest-worker.cjs')
    expect(fs.existsSync(compiledWorkerPath)).toBe(true)
  }, 30_000)

  afterAll(() => {
    if (workerBuildDir) {
      fs.rmSync(workerBuildDir, { recursive: true, force: true })
    }
  })

  it('produces bit-for-bit identical result to runCostAwareBacktestPure via sync fallback and real worker_threads', async () => {
    const barsA = makeOhlcvBars('510300', 'CN_ETF', 240, 4.0, 0.0005, 0.009)
    const barsB = makeOhlcvBars('518880', 'CN_ETF', 240, 5.2, 0.0004, 0.006)
    const benchBars = makeOhlcvBars('000300', 'CN_A', 240, 3800, 0.0002, 0.007)

    const largeInput: RunCostAwareBacktestInput = {
      request: {
        strategyId: 'etf_dual_momentum',
        universe: [
          { symbol: '510300', market: 'CN_ETF' },
          { symbol: '518880', market: 'CN_ETF' }
        ],
        lookbackDays: 60,
        rebalanceIntervalDays: 20,
        commissionBps: 5,
        slippageBps: 10
      },
      seriesByKey: new Map([
        ['CN_ETF:510300', barsA],
        ['CN_ETF:518880', barsB]
      ]),
      benchmarkBars: benchBars,
      locale: 'en',
      nowIso: '2026-12-13T10:00:00.000Z'
    }

    expect(countBacktestSeriesBars(largeInput.seriesByKey)).toBeGreaterThanOrEqual(
      BACKTEST_WORKER_MIN_BARS
    )

    const pureExpected = runCostAwareBacktestPure(largeInput)
    expect(pureExpected.status).toBe('ok')
    expect(pureExpected.parameterStability).toHaveLength(9)

    // 1. Explicit sync fallback path
    let syncMode = ''
    const syncRes = await runCostAwareBacktestWithWorker(largeInput, {
      forceSyncFallback: true,
      onExecutionMode: (mode) => {
        syncMode = mode
      }
    })
    expect(syncMode).toBe('sync')
    expect(syncRes).toEqual(pureExpected)

    // 2. Real Node worker_threads execution path (compiled CJS worker)
    let workerMode = ''
    const workerRes = await runCostAwareBacktestWithWorker(largeInput, {
      workerScriptPath: compiledWorkerPath,
      timeoutMs: 10_000,
      onExecutionMode: (mode) => {
        workerMode = mode
      }
    })
    expect(workerMode).toBe('worker')
    expect(workerRes).toEqual(pureExpected)

    // 3. Single-symbol MA trend strategy in real worker thread
    const maBars = makeOhlcvBars('SPY', 'US', 450, 480, 0.0004, 0.008)
    const maInput: RunCostAwareBacktestInput = {
      request: {
        strategyId: 'ma_trend_filter',
        symbol: 'SPY',
        market: 'US',
        fastMa: 20,
        slowMa: 60,
        commissionBps: 3,
        slippageBps: 5
      },
      seriesByKey: new Map([['US:SPY', maBars]]),
      benchmarkBars: null,
      locale: 'zh-CN',
      nowIso: '2026-12-13T10:00:00.000Z'
    }
    const pureMa = runCostAwareBacktestPure(maInput)
    let maWorkerMode = ''
    const workerMa = await runCostAwareBacktestWithWorker(maInput, {
      workerScriptPath: compiledWorkerPath,
      onExecutionMode: (mode) => {
        maWorkerMode = mode
      }
    })
    expect(maWorkerMode).toBe('worker')
    expect(workerMa).toEqual(pureMa)
  })

  it('gracefully falls back to sync when worker startup fails and terminates hung workers on timeout', async () => {
    const bars = makeOhlcvBars('QQQ', 'US', 420, 420, 0.0005, 0.007)
    const input: RunCostAwareBacktestInput = {
      request: {
        strategyId: 'dca_periodic',
        symbol: 'QQQ',
        market: 'US',
        rebalanceIntervalDays: 20,
        commissionBps: 5,
        slippageBps: 5
      },
      seriesByKey: new Map([['US:QQQ', bars]]),
      locale: 'en',
      nowIso: '2026-12-13T11:00:00.000Z'
    }
    const expected = runCostAwareBacktestPure(input)

    // 1. Broken worker script startup failure -> automatic graceful fallback
    const brokenScript = path.join(workerBuildDir, 'broken-worker.cjs')
    fs.writeFileSync(brokenScript, 'throw new Error("simulated startup crash");\n', 'utf8')
    let fallbackMode = ''
    const fallbackRes = await runCostAwareBacktestWithWorker(input, {
      workerScriptPath: brokenScript,
      onExecutionMode: (mode) => {
        fallbackMode = mode
      }
    })
    expect(fallbackMode).toBe('worker_fallback')
    expect(fallbackRes).toEqual(expected)

    // 2. Hung worker script -> terminated on timeout without hanging test runner
    const hangScript = path.join(workerBuildDir, 'hang-worker.cjs')
    fs.writeFileSync(hangScript, 'setInterval(() => {}, 1000);\n', 'utf8')
    const startedAt = Date.now()
    await expect(
      runCostAwareBacktestWithWorker(input, {
        workerScriptPath: hangScript,
        timeoutMs: 180
      })
    ).rejects.toThrow(/timed out/i)
    expect(Date.now() - startedAt).toBeLessThan(4_000)
  })
})

// ---------------------------------------------------------------------------
// 3. BenchmarkPulseHelpers: ordering, changeBps, staleness, regime map parity
// ---------------------------------------------------------------------------

describe('benchmarkPulseHelpers', () => {
  let dbDir: string
  let engine: SqliteEngine
  let repo: PortfolioRepository

  beforeEach(() => {
    dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-v100-pulse-'))
    engine = new SqliteEngine(path.join(dbDir, 'pulse.db'))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    repo = new PortfolioRepository(engine, {
      nowProvider: () => new Date('2026-12-13T04:00:00.000Z') // 2026-12-13 12:00 Asia/Shanghai
    })
  })

  afterEach(() => {
    engine.close()
    fs.rmSync(dbDir, { recursive: true, force: true })
  })

  it('matches MAJOR_PULSE_ORDER, computes half-even changeBps, enforces 7-day staleness, and matches PortfolioRepository parity', () => {
    const insertPoint = (bmId: string, date: string, valueScaled: number, source = 'eastmoney') => {
      engine.run(
        `INSERT INTO benchmark_points (
          benchmark_id, point_date, value_scaled, currency, source, is_manual, first_available_at
        ) VALUES (?, ?, ?, 'CNY', ?, 0, '2026-12-13T00:00:00.000Z')`,
        bmId,
        date,
        valueScaled,
        source
      )
    }

    // bm-csi300: fresh (2026-12-12 -> 1 day old <= 7), +250 bps (4000 -> 4100)
    insertPoint('bm-csi300', '2026-12-11', 4000 * PRICE_SCALE, 'eastmoney')
    insertPoint('bm-csi300', '2026-12-12', 4100 * PRICE_SCALE, 'eastmoney')

    // bm-hsi: exactly 7 days old (2026-12-06 -> 13 - 6 = 7, NOT stale)
    insertPoint('bm-hsi', '2026-12-05', 20000 * PRICE_SCALE, 'yahoo')
    insertPoint('bm-hsi', '2026-12-06', 19800 * PRICE_SCALE, 'yahoo')

    // bm-sp500: 8 days old (2026-12-05 -> 13 - 5 = 8 > 7, IS stale), +100 bps
    insertPoint('bm-sp500', '2026-12-04', 5000 * PRICE_SCALE, 'yahoo')
    insertPoint('bm-sp500', '2026-12-05', 5050 * PRICE_SCALE, 'yahoo')

    // bm-ndx100: only 1 point (changeBps = null, excluded from regime map)
    insertPoint('bm-ndx100', '2026-12-12', 21000 * PRICE_SCALE, 'yahoo')

    const nowProvider = () => new Date('2026-12-13T04:00:00.000Z')
    const pulse = queryBenchmarkPulse(
      {
        engine,
        listBenchmarks: (opts) => repo.listBenchmarks(opts),
        nowProvider,
        localizeBenchmark
      },
      'en'
    )

    // First entries follow exact MAJOR_PULSE_ORDER
    const firstSixIds = pulse.slice(0, MAJOR_PULSE_ORDER.length).map((p) => p.id)
    expect(firstSixIds).toEqual([...MAJOR_PULSE_ORDER])

    const csi300 = pulse.find((p) => p.id === 'bm-csi300')!
    expect(csi300.changeBps).toBe(250)
    expect(csi300.isStale).toBe(false)
    expect(csi300.pointCount).toBe(2)
    expect(csi300.latestDate).toBe('2026-12-12')

    const hsi = pulse.find((p) => p.id === 'bm-hsi')!
    expect(hsi.changeBps).toBe(-100)
    expect(hsi.isStale).toBe(false)

    const sp500 = pulse.find((p) => p.id === 'bm-sp500')!
    expect(sp500.changeBps).toBe(100)
    expect(sp500.isStale).toBe(true)

    const ndx100 = pulse.find((p) => p.id === 'bm-ndx100')!
    expect(ndx100.changeBps).toBeNull()
    expect(ndx100.pointCount).toBe(1)

    // 100% parity with PortfolioRepository.getBenchmarkPulse
    expect(pulse).toEqual(repo.getBenchmarkPulse('en'))
  })

  it('queryBenchmarkPointsMapForRegime keys by both code and id, respects toDate & limitPerBenchmark, and skips < 2 points', () => {
    const benchmarks: BenchmarkDefinitionRecord[] = [
      {
        id: 'bm-csi300',
        code: 'CSI300',
        name: 'CSI 300',
        kind: 'index_price',
        symbol: '000300',
        market: 'CN_A',
        currency: 'CNY',
        priceUnit: 'share',
        providerSource: 'eastmoney',
        licenseNote: 'public',
        blendComponentsJson: null,
        rebalanceFreq: 'none',
        isBuiltin: true,
        active: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      },
      {
        id: 'bm-single',
        code: 'SINGLE',
        name: 'Single Point',
        kind: 'index_price',
        symbol: 'SGL',
        market: 'US',
        currency: 'USD',
        priceUnit: 'share',
        providerSource: 'manual',
        licenseNote: 'public',
        blendComponentsJson: null,
        rebalanceFreq: 'none',
        isBuiltin: false,
        active: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
    ]

    const pointsByBm: Record<string, BenchmarkPointRecord[]> = {
      'bm-csi300': [
        {
          benchmarkId: 'bm-csi300',
          pointDate: '2026-12-09',
          valueScaled: 3900 * PRICE_SCALE,
          currency: 'CNY',
          source: 'test',
          isManual: false,
          firstAvailableAt: '2026-12-09T00:00:00.000Z'
        },
        {
          benchmarkId: 'bm-csi300',
          pointDate: '2026-12-10',
          valueScaled: 3950 * PRICE_SCALE,
          currency: 'CNY',
          source: 'test',
          isManual: false,
          firstAvailableAt: '2026-12-10T00:00:00.000Z'
        },
        {
          benchmarkId: 'bm-csi300',
          pointDate: '2026-12-11',
          valueScaled: 4000 * PRICE_SCALE,
          currency: 'CNY',
          source: 'test',
          isManual: false,
          firstAvailableAt: '2026-12-11T00:00:00.000Z'
        },
        {
          benchmarkId: 'bm-csi300',
          pointDate: '2026-12-12',
          valueScaled: 4050 * PRICE_SCALE,
          currency: 'CNY',
          source: 'test',
          isManual: false,
          firstAvailableAt: '2026-12-12T00:00:00.000Z'
        }
      ],
      'bm-single': [
        {
          benchmarkId: 'bm-single',
          pointDate: '2026-12-11',
          valueScaled: 100 * PRICE_SCALE,
          currency: 'USD',
          source: 'test',
          isManual: false,
          firstAvailableAt: '2026-12-11T00:00:00.000Z'
        }
      ]
    }

    const regimeMap = queryBenchmarkPointsMapForRegime(
      {
        listBenchmarks: () => benchmarks,
        loadBenchmarkPoints: (bmId, _from, toDate) =>
          (pointsByBm[bmId] ?? []).filter((p) => !toDate || p.pointDate <= toDate)
      },
      { toDate: '2026-12-11', limitPerBenchmark: 2 }
    )

    expect(regimeMap.has('bm-single')).toBe(false)
    expect(regimeMap.has('SINGLE')).toBe(false)
    expect(regimeMap.get('CSI300')).toEqual([
      { date: '2026-12-10', valueScaled: 3950 * PRICE_SCALE },
      { date: '2026-12-11', valueScaled: 4000 * PRICE_SCALE }
    ])
    expect(regimeMap.get('bm-csi300')).toEqual(regimeMap.get('CSI300'))
  })
})

// ---------------------------------------------------------------------------
// 4. scripts/smoke-packaged-electron.mjs: ESM syntax + CLI failure sanity
// ---------------------------------------------------------------------------

describe('smoke-packaged-electron.mjs CLI sanity', () => {
  const scriptPath = path.resolve(__dirname, '../../scripts/smoke-packaged-electron.mjs')

  it('passes node --check ESM syntax validation and --help exits 0', () => {
    const syntax = spawnSync(process.execPath, ['--check', scriptPath], {
      encoding: 'utf8',
      windowsHide: true
    })
    expect(syntax.status).toBe(0)

    const help = spawnSync(process.execPath, [scriptPath, '--help'], {
      encoding: 'utf8',
      windowsHide: true
    })
    expect(help.status).toBe(0)
    expect(help.stdout).toContain('--unpacked-dir')
  })

  it('fails cleanly with exit code 1 when pointed at nonexistent --unpacked-dir or incomplete package dir', () => {
    const nonexistent = path.join(os.tmpdir(), `hf-does-not-exist-${Date.now()}`)
    const missingRun = spawnSync(
      process.execPath,
      [scriptPath, '--unpacked-dir', nonexistent],
      { encoding: 'utf8', windowsHide: true }
    )
    expect(missingRun.status).toBe(1)
    expect(missingRun.stderr).toContain('FAIL:')

    const incompleteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-incomplete-pkg-'))
    try {
      // Create empty Gildstep.exe (0 bytes) so non-empty check must reject it
      fs.writeFileSync(path.join(incompleteDir, 'Gildstep.exe'), '')
      const emptyRun = spawnSync(
        process.execPath,
        [scriptPath, `--unpacked-dir=${incompleteDir}`],
        { encoding: 'utf8', windowsHide: true }
      )
      expect(emptyRun.status).toBe(1)
      expect(emptyRun.stderr).toContain('Gildstep.exe')
    } finally {
      fs.rmSync(incompleteDir, { recursive: true, force: true })
    }
  })
})
