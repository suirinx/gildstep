import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_LOCAL_AGENT_CONFIG } from '../../src/shared/engine/agentContext'
import { buildAgentContextPackSchema, runLocalAgentAnalysisSchema } from '../../src/shared/schemas/ipc'
import type { RunLocalAgentAnalysisResult } from '../../src/shared/types/ipc'
import { DbEngineError } from '../../src/main/db/engine'
import {
  AGENT_CONFIG_FILE_NAME,
  AGENT_OUTPUT_BYTE_CAP,
  buildAgyStreamJsonStdin,
  buildMinimalChildEnv,
  createLocalAgentService,
  parseAgyStreamJsonOutput,
  parseNpmShimEntrypoint,
  readBoundedOutputFile,
  resolveExecutableInTrustedPath,
  shouldFireMarketCloseReminder,
  unwrapAgentEnvelope,
  type AgentRunSecurityContext,
  type LocalAgentServiceDeps,
  type PersistAgentResultArgs,
  type SpawnLike
} from '../../src/main/services/agent/localAgentService'

interface MockSpawnAction {
  stdout?: string
  stderr?: string
  code?: number | null
  error?: Error
  delayMs?: number
  hang?: boolean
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
      killed: boolean
      kill: () => boolean
    }
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.pid = 42424
    child.killed = false

    const rec: RecordedCall = { cmd, args: [...args], opts, stdinText: '' }
    calls.push(rec)

    const stdinChunks: Buffer[] = []
    child.stdin.on('data', (c: Buffer) => stdinChunks.push(c))

    let closed = false
    const finish = (code: number | null): void => {
      if (closed) return
      closed = true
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
      if (action.hang) {
        opts.signal?.addEventListener('abort', () => {
          queueMicrotask(() => finish(null))
        })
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

const VALID_ARTIFACT = {
  schemaVersion: 1,
  title: '组合均衡复盘',
  summary: '组合结构整体稳健，建议按既定纪律执行再平衡。',
  marketRegime: '温和震荡',
  portfolioDiagnosis: ['现金垫充足'],
  actionPlan: ['维持核心定投'],
  riskWarnings: ['留意美股估值波动'],
  signals: [
    {
      symbol: '510300',
      name: '沪深300ETF',
      market: 'CN_ETF',
      rawScore: 76,
      rawAction: 'buy',
      confidence: 'high',
      horizonDays: 30,
      thesis: '估值处于中枢偏低区间',
      catalysts: ['盈利修复'],
      risks: ['需求波动'],
      invalidationCondition: '跌破 3.5',
      entryPriceScaled: 4_200_000,
      targetPriceScaled: 4_800_000,
      stopLossPriceScaled: 3_800_000
    }
  ],
  disclaimer: '仅供参考，不构成投资建议。'
}

let workDir: string
let securityDir: string
let tempRootDir: string
let trustedBinDir: string
let persistedCalls: PersistAgentResultArgs[]

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fv-v7-agent-test-'))
  securityDir = path.join(workDir, 'security')
  tempRootDir = path.join(workDir, 'tmp')
  trustedBinDir = path.join(workDir, 'trusted-bin')
  fs.mkdirSync(securityDir, { recursive: true })
  fs.mkdirSync(tempRootDir, { recursive: true })
  fs.mkdirSync(trustedBinDir, { recursive: true })
  persistedCalls = []
})

afterEach(() => {
  try {
    fs.rmSync(workDir, { recursive: true, force: true })
  } catch {
    // ignore
  }
})

function touch(p: string, content = 'stub'): string {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content, 'utf8')
  return p
}

function makeDeps(overrides: Partial<LocalAgentServiceDeps> = {}): LocalAgentServiceDeps {
  return {
    securityDir,
    tempRootDir,
    platform: 'win32',
    env: {
      PATH: trustedBinDir,
      SystemRoot: 'C:\\Windows',
      TEMP: tempRootDir,
      SECRET_HOST_TOKEN: 'SHOULD_NEVER_LEAK_TO_CHILD',
      ELECTRON_RUN_AS_NODE: '1'
    },
    now: () => new Date('2026-03-02T16:30:00.000Z'),
    buildPrompt: async (args) => ({
      combinedPrompt: `PROMPT:${args.strategyLens}:${args.includeAmounts}`,
      promptHash: 'abc1234567890def',
      privacyMode: args.privacyRatioOnly ? 'privacy_ratio_only' : 'full_amounts',
      asOfDate: args.asOfDate ?? '2026-03-02',
      scope: args.scope,
      groupScopeKey: args.groupScopeKey,
      contextPackSummary: { lens: args.strategyLens }
    }),
    persistResult: (args): Omit<RunLocalAgentAnalysisResult, 'durationMs'> => {
      persistedCalls.push(args)
      return {
        report: {
          id: 'rep-1',
          profile: 'real',
          provider: args.provider,
          modelLabel: args.modelLabel,
          strategyLens: args.strategyLens,
          scope: args.scope,
          groupScopeKey: args.groupScopeKey,
          privacyMode: args.privacyMode,
          asOfDate: args.asOfDate,
          title: args.payload.title,
          summary: args.payload.summary,
          payload: args.payload,
          rawResponseText: args.rawResponseText,
          promptHash: args.promptHash,
          signalCount: args.payload.signals.length,
          createdAt: '2026-03-02T16:30:00.000Z'
        },
        signals: [],
        invalidatedSignalIds: [],
        warnings: args.warnings
      }
    },
    ...overrides
  }
}

describe('local agent config & security boundaries', () => {
  it('validates a single nonblank symbol for both copy and CLI requests', () => {
    for (const schema of [buildAgentContextPackSchema, runLocalAgentAnalysisSchema]) {
      const request = { targetMode: 'single_symbol', focusSymbols: [' AAA '] }
      expect(schema.parse(request)).toMatchObject({ targetMode: 'single_symbol', focusSymbols: ['AAA'] })
      expect(schema.safeParse({ ...request, targetMode: 'invalid' }).success).toBe(false)
      for (const focusSymbols of [undefined, [], ['   '], ['AAA', 'BBB']]) {
        expect(schema.safeParse({ ...request, focusSymbols }).success).toBe(false)
      }
    }
  })

  it('returns defaults with privacy_ratio_only (includeAmounts false), reminder off, and persists safe updates atomically', () => {
    const svc = createLocalAgentService(makeDeps())
    expect(svc.getConfig()).toMatchObject(DEFAULT_LOCAL_AGENT_CONFIG)
    expect(svc.isMarketCloseReminderEnabled()).toBe(false)

    const updated = svc.updateConfig({
      preferredProvider: 'codex',
      includeAmounts: false,
      defaultStrategyLens: 'crisis_hedge',
      customCliArgsPreset: 'output_file_arg',
      timeoutSeconds: 240,
      maxIntelHeadlines: 10,
      marketCloseReminderEnabled: true
    })
    expect(updated.privacyMode).toBe('privacy_ratio_only')
    expect(updated.includeAmounts).toBe(false)
    expect(updated.marketCloseReminderEnabled).toBe(true)
    expect(updated.customCliArgsPreset).toBe('output_file_arg')
    expect(createLocalAgentService(makeDeps()).getConfig()).toMatchObject({
      preferredProvider: 'codex',
      includeAmounts: false,
      privacyMode: 'privacy_ratio_only',
      customCliArgsPreset: 'output_file_arg',
      marketCloseReminderEnabled: true
    })
  })

  it('falls back to defaults on corrupt JSON and preserves backup before overwrite', () => {
    const file = path.join(securityDir, AGENT_CONFIG_FILE_NAME)
    fs.writeFileSync(file, '{broken', 'utf8')
    const svc = createLocalAgentService(makeDeps())
    expect(svc.getConfig()).toMatchObject(DEFAULT_LOCAL_AGENT_CONFIG)
    svc.updateConfig({ timeoutSeconds: 60 })
    const baks = fs.readdirSync(securityDir).filter((n) => n.includes('.corrupt-'))
    expect(baks).toHaveLength(1)
  })

  it('manages custom CLI binary strictly through main-owned approval without leaking raw paths', () => {
    const customExe = touch(path.join(workDir, 'tools', 'my-agent.exe'))
    const svc = createLocalAgentService(makeDeps())
    expect(svc.getConfig().customCliConfigured).toBe(false)
    expect(svc.getConfig().customCliLabel).toBeNull()

    const approved = svc.setApprovedCustomCli(customExe)
    expect(approved.customCliConfigured).toBe(true)
    expect(approved.customCliLabel).toBe('my-agent.exe')
    expect(JSON.stringify(approved)).not.toContain(workDir)

    const cleared = svc.clearApprovedCustomCli()
    expect(cleared.customCliConfigured).toBe(false)
    expect(cleared.customCliLabel).toBeNull()
  })

  it('[P1] filters child process env to strict minimal allowlist (stripping secrets)', () => {
    const filtered = buildMinimalChildEnv({
      PATH: 'C:\\Windows\\System32',
      SystemRoot: 'C:\\Windows',
      TEMP: 'C:\\Temp',
      HTTP_PROXY: 'http://127.0.0.1:7890',
      ELECTRON_RUN_AS_NODE: '1',
      MY_SECRET_API_KEY: 'topsecret',
      WEBDAV_PASSWORD: 'pw'
    })
    expect(filtered.PATH).toBe('C:\\Windows\\System32')
    expect(filtered.HTTP_PROXY).toBe('http://127.0.0.1:7890')
    expect(filtered.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(filtered.MY_SECRET_API_KEY).toBeUndefined()
    expect(filtered.WEBDAV_PASSWORD).toBeUndefined()
  })

  it('[P1] trusted PATH resolution ignores CWD / relative PATH entries and never spawns where.exe', async () => {
    const resolved = resolveExecutableInTrustedPath(
      ['agy'],
      { PATH: '.;..;rel-cwd;.\\bin' },
      'win32',
      () => true
    )
    expect(resolved).toBeNull()

    const spawn = makeSpawn(() => ({ stdout: '1.5.28\n' }))
    const svc = createLocalAgentService(makeDeps({ spawnImpl: spawn.impl, env: { PATH: '.;relative' } }))
    const providers = await svc.detectProviders()
    expect(providers.find((p) => p.provider === 'agy')?.available).toBe(false)
    expect(spawn.calls.some((c) => c.cmd.toLowerCase().includes('where'))).toBe(false)
  })
})

describe('verified agy 1.5.28 NDJSON protocol, codex, custom presets & concurrency', () => {
  it('[P1] runs agy via stdin NDJSON stream-json protocol with unit-suffixed timeout and ZERO prompt.txt', async () => {
    touch(path.join(trustedBinDir, 'agy.exe'))
    let filesInCwd: string[] = []
    const ndjsonStdout = [
      JSON.stringify({ event: 'status', message: 'thinking' }),
      JSON.stringify({
        event: 'result',
        status: 'OK',
        model: 'agy-1.5.28',
        response: JSON.stringify(VALID_ARTIFACT)
      })
    ].join('\n')

    const spawn = makeSpawn((_cmd, _args, opts) => ({
      stdout: ndjsonStdout,
      onRun: () => {
        if (typeof opts.cwd === 'string') filesInCwd = fs.readdirSync(opts.cwd)
      }
    }))

    const buildPrompt = vi.fn(makeDeps().buildPrompt)
    const svc = createLocalAgentService(makeDeps({
      spawnImpl: spawn.impl, buildPrompt,
      captureRunContext: (runId) => ({
        runId, expectedProfile: 'demo', startSessionEpoch: 1, startLedgerGen: 1
      }),
      tempRootDir: (profile) => path.join(tempRootDir, profile, '.staging')
    }))
    const res = await svc.runLocalAnalysis({
      provider: 'agy', strategyLens: 'rebalance_value', targetMode: 'single_symbol', focusSymbols: [' AAA ']
    })
    expect(buildPrompt).toHaveBeenCalledWith(expect.objectContaining({
      targetMode: 'single_symbol', focusSymbols: ['AAA']
    }))
    expect(res.report.title).toBe(VALID_ARTIFACT.title)
    expect(res.report.modelLabel).toBe('agy-1.5.28')

    expect(spawn.calls).toHaveLength(1)
    const call = spawn.calls[0]
    expect(path.basename(String(call.opts.cwd))).toMatch(/^gs-agent-/)
    expect(path.dirname(String(call.opts.cwd))).toBe(path.join(tempRootDir, 'demo', '.staging'))
    expect(call.opts.shell).toBe(false)
    expect(call.opts.env?.SECRET_HOST_TOKEN).toBeUndefined()
    expect(call.opts.env?.ELECTRON_RUN_AS_NODE).toBeUndefined()
    // Exact verified agy 1.5.28 argv flags
    expect(call.args).toContain('--input-format')
    expect(call.args[call.args.indexOf('--input-format') + 1]).toBe('stream-json')
    expect(call.args).toContain('--output-format')
    expect(call.args[call.args.indexOf('--output-format') + 1]).toBe('stream-json')
    expect(call.args).not.toContain('--print')
    expect(call.args).toContain('--print-timeout')
    expect(call.args[call.args.indexOf('--print-timeout') + 1]).toBe('180s')
    // Pure UTF-8 NDJSON stdin with ZERO BOM
    expect(call.stdinText.charCodeAt(0)).not.toBe(0xfeff)
    expect(call.stdinText.endsWith('\n')).toBe(true)
    const stdinObj = JSON.parse(call.stdinText.trim())
    expect(stdinObj).toEqual({
      event: 'user',
      message: { content: 'PROMPT:rebalance_value:false' }
    })
    // Stdin-only provider must NOT write prompt.txt to disk!
    expect(filesInCwd).toContain('schema.json')
    expect(filesInCwd).not.toContain('prompt.txt')
    // Temp dir cleaned up
    expect(fs.readdirSync(path.join(tempRootDir, 'demo', '.staging'))).toEqual([])
  })

  it('[P1] parses agy stream-json object response & surfaces ERROR events cleanly', () => {
    const okObj = parseAgyStreamJsonOutput(
      `${JSON.stringify({ event: 'result', status: 'OK', response: VALID_ARTIFACT })}\n`
    )
    expect(okObj.isError).toBe(false)
    expect(JSON.parse(okObj.text).title).toBe(VALID_ARTIFACT.title)

    const errObj = parseAgyStreamJsonOutput(
      `${JSON.stringify({ event: 'result', status: 'ERROR', error: 'sandbox denied' })}\n`
    )
    expect(errObj.isError).toBe(true)
    expect(errObj.text).toContain('sandbox denied')
    expect(buildAgyStreamJsonStdin('hello')).toBe('{"event":"user","message":{"content":"hello"}}\n')
  })

  it('runs codex reading -o output.json via bounded fd and rejects oversized output.json', async () => {
    touch(path.join(trustedBinDir, 'codex.exe'))
    const spawn = makeSpawn((_cmd, args) => ({
      onRun: () => {
        const outIdx = args.indexOf('-o')
        if (outIdx !== -1) fs.writeFileSync(args[outIdx + 1], JSON.stringify(VALID_ARTIFACT), 'utf8')
      }
    }))
    const svc = createLocalAgentService(makeDeps({ spawnImpl: spawn.impl }))
    const res = await svc.runLocalAnalysis({ provider: 'codex' })
    expect(res.report.provider).toBe('codex')
    expect(fs.readdirSync(tempRootDir)).toEqual([])

    // Direct bounded reader check for oversized file
    const hugePath = path.join(workDir, 'huge.json')
    fs.writeFileSync(hugePath, Buffer.alloc(AGENT_OUTPUT_BYTE_CAP + 16, 0x61))
    expect(() => readBoundedOutputFile(hugePath, AGENT_OUTPUT_BYTE_CAP)).toThrow(DbEngineError)
  })

  it('[P1] enforces single-flight concurrency WITHOUT overwriting or clearing first run immutable context', async () => {
    touch(path.join(trustedBinDir, 'agy.exe'))
    let ctxSeq = 0
    const capturedContexts: AgentRunSecurityContext[] = []
    const spawn = makeSpawn(() => ({
      delayMs: 40,
      stdout: `${JSON.stringify({ event: 'result', status: 'OK', response: VALID_ARTIFACT })}\n`
    }))

    const svc = createLocalAgentService(
      makeDeps({
        spawnImpl: spawn.impl,
        captureRunContext: (runId) => {
          ctxSeq += 1
          const ctx: AgentRunSecurityContext = {
            runId,
            expectedProfile: 'real',
            startSessionEpoch: ctxSeq,
            startLedgerGen: 10 + ctxSeq
          }
          capturedContexts.push(ctx)
          return ctx
        }
      })
    )

    const firstPromise = svc.runLocalAnalysis({ provider: 'agy', runId: 'run-first' })
    // Concurrent second call must immediately fail with AGENT_RUN_IN_PROGRESS without invoking captureRunContext
    await expect(svc.runLocalAnalysis({ provider: 'agy', runId: 'run-second' })).rejects.toMatchObject({
      code: 'AGENT_RUN_IN_PROGRESS'
    })
    const firstResult = await firstPromise
    expect(firstResult.report.title).toBe(VALID_ARTIFACT.title)
    expect(capturedContexts).toHaveLength(1)
    expect(persistedCalls[0].runContext).toEqual({
      runId: 'run-first',
      expectedProfile: 'real',
      startSessionEpoch: 1,
      startLedgerGen: 11
    })
  })

  it('[P1] awaits Windows taskkill tree termination on cancel and cleans temp dir after close', async () => {
    touch(path.join(trustedBinDir, 'agy.exe'))
    let sawTaskkill = false
    const spawn = makeSpawn((cmd) => {
      if (cmd.toLowerCase().includes('taskkill')) {
        sawTaskkill = true
        return { code: 0 }
      }
      return { hang: true }
    })

    const svc = createLocalAgentService(makeDeps({ spawnImpl: spawn.impl }))
    const p = svc.runLocalAnalysis({ provider: 'agy', runId: 'run-cancel' })
    await new Promise((r) => setTimeout(r, 15))
    expect(svc.cancelRun({ runId: 'run-cancel' })).toEqual({ cancelled: true, activeRunId: 'run-cancel' })
    await expect(p).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(sawTaskkill).toBe(true)
    expect(fs.readdirSync(tempRootDir)).toEqual([])
  })

  it('[Round 2 P1/P2] omits AbortSignal from Windows spawn, runs taskkill /T /F before SIGKILL, and rejects hard links in readBoundedOutputFile', async () => {
    touch(path.join(trustedBinDir, 'agy.exe'))
    const order: string[] = []
    let receivedSignal: unknown = 'unset'
    const customSpawn: SpawnLike = ((cmd: string, args: readonly string[], opts?: { signal?: unknown }) => {
      if (cmd.toLowerCase().includes('taskkill')) {
        order.push(`taskkill:${args.join(' ')}`)
        const killer = new EventEmitter() as unknown as ChildProcess
        setTimeout(() => killer.emit('close', 0), 10)
        return killer
      }
      receivedSignal = opts?.signal
      const child = new EventEmitter() as unknown as ChildProcess & {
        stdin: PassThrough
        stdout: PassThrough
        stderr: PassThrough
        pid: number
        exitCode: number | null
      }
      child.stdin = new PassThrough()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.pid = 42424
      child.exitCode = null
      child.kill = ((sig?: NodeJS.Signals | number) => {
        order.push(`kill:${sig ?? 'default'}`)
        child.exitCode = 1
        setTimeout(() => child.emit('close', null), 5)
        return true
      }) as ChildProcess['kill']
      return child
    }) as unknown as SpawnLike

    const svc = createLocalAgentService(makeDeps({ spawnImpl: customSpawn, platform: 'win32' }))
    const runPromise = svc.runLocalAnalysis({ provider: 'agy', runId: 'run-win-tree' })
    await new Promise((r) => setTimeout(r, 15))
    expect(receivedSignal).toBeUndefined()
    svc.cancelRun({ runId: 'run-win-tree' })
    await expect(runPromise).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(order[0]).toContain('taskkill:/PID 42424 /T /F')
    expect(order[1]).toBe('kill:SIGKILL')

    // readBoundedOutputFile MUST reject hard links (nlink > 1)
    const origFile = path.join(tempRootDir, 'orig-output.json')
    const linkFile = path.join(tempRootDir, 'hardlink-output.json')
    fs.writeFileSync(origFile, '{"ok":true}', 'utf8')
    fs.linkSync(origFile, linkFile)
    expect(() => readBoundedOutputFile(linkFile)).toThrow(/硬链接/)
  })

  it('supports manual import and pure shim/envelope/market-close-reminder helpers', () => {
    const svc = createLocalAgentService(makeDeps())
    const manual = svc.importManualResult({
      rawText: '```json\n' + JSON.stringify(VALID_ARTIFACT) + '\n```',
      strategyLens: 'dividend_cashflow'
    })
    expect(manual.report.provider).toBe('manual_paste')
    expect(
      parseNpmShimEntrypoint('"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*', 'C:\\tools')
    ).toBe(path.join('C:\\tools', 'node_modules', '@openai', 'codex', 'bin', 'codex.js'))
    expect(unwrapAgentEnvelope(JSON.stringify({ response: VALID_ARTIFACT })).isError).toBe(false)

    // Market close reminder: Friday 15:20 Shanghai (07:20 UTC) vs Saturday vs locked
    const fri1520 = new Date('2026-12-11T07:20:00.000Z')
    const fri1500 = new Date('2026-12-11T07:00:00.000Z')
    const sat1520 = new Date('2026-12-12T07:20:00.000Z')
    expect(shouldFireMarketCloseReminder({ now: fri1520, enabled: true, locked: false, lastFiredDate: null }).fire).toBe(true)
    expect(shouldFireMarketCloseReminder({ now: fri1500, enabled: true, locked: false, lastFiredDate: null }).fire).toBe(false)
    expect(shouldFireMarketCloseReminder({ now: sat1520, enabled: true, locked: false, lastFiredDate: null }).fire).toBe(false)
    expect(shouldFireMarketCloseReminder({ now: fri1520, enabled: true, locked: true, lastFiredDate: null }).fire).toBe(false)
    expect(
      shouldFireMarketCloseReminder({ now: fri1520, enabled: true, locked: false, lastFiredDate: '2026-12-11' }).fire
    ).toBe(false)
  })
})
