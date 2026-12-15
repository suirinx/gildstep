import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseAndValidateResearchArtifact } from '../src/shared/engine/agentContext'
import {
  GOLDEN_AGENT_EVAL_SCENARIOS,
  MAX_BOUNDED_TOOL_RETRIES,
  computeSplitAdjustedReturnAudit,
  enforceDegradedDataConfidenceGuardrail,
  evaluateAgentGuardrailConsistency,
  evaluateAgentTrajectoryScenario,
  evaluateToolRetryGuardrail,
  redactStreamChunkForPrivacyMode,
  runAgentTrajectoryEvalSuite,
  type AgentStreamEvent,
  type AgentTrajectoryEvalScenario
} from '../src/shared/engine/agentTrajectoryEval'
import type { RunLocalAgentAnalysisResult } from '../src/shared/types/ipc'
import { DbEngineError } from '../src/main/db/engine'
import {
  MAX_STREAM_CHUNK_CHARS,
  createLocalAgentService,
  evaluateAgentGuardrailConsistency as evaluateGuardrailFromService,
  type LocalAgentServiceDeps,
  type PersistAgentResultArgs,
  type SpawnLike
} from '../src/main/services/agent/localAgentService'

// ---------------------------------------------------------------------------
// Streaming mock spawn harness (supports multi-chunk & Buffer-split streaming)
// ---------------------------------------------------------------------------

interface StreamChunkStep {
  data: Buffer | string
  delayMs?: number
}

interface MockStreamAction {
  chunks?: StreamChunkStep[]
  stdout?: string
  stderr?: string
  code?: number | null
  error?: Error
  hang?: boolean
  onRun?: (ctx: {
    cmd: string
    args: string[]
    opts: SpawnOptions
    stdinText: string
  }) => void
}

function makeStreamingSpawn(
  handler: (cmd: string, args: string[], opts: SpawnOptions) => MockStreamAction
) {
  const calls: Array<{ cmd: string; args: string[]; opts: SpawnOptions; stdinText: string }> = []
  let nextPid = 81000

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
    child.pid = nextPid++
    child.exitCode = null
    child.killed = false

    const rec = { cmd, args: [...args], opts, stdinText: '' }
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
      if (action.hang) {
        opts.signal?.addEventListener('abort', () => {
          queueMicrotask(() => finish(null))
        })
        return
      }

      const emitChunks = async (): Promise<void> => {
        if (action.chunks && action.chunks.length > 0) {
          for (const step of action.chunks) {
            if (closed) return
            if (step.delayMs && step.delayMs > 0) {
              await new Promise((r) => setTimeout(r, step.delayMs))
            }
            if (closed) return
            child.stdout.write(step.data)
          }
        } else if (action.stdout) {
          child.stdout.write(action.stdout)
        }
        if (action.stderr) {
          child.stderr.write(action.stderr)
        }
        finish(action.code ?? 0)
      }

      queueMicrotask(() => {
        void emitChunks()
      })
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

function makeArtifact(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    schemaVersion: 1,
    title: 'v1.5.0 Streaming Portfolio Review',
    summary: 'Core holdings aligned with valuation discipline and trend momentum.',
    marketRegime: 'Constructive uptrend',
    portfolioDiagnosis: ['Cash buffer healthy'],
    actionPlan: ['Maintain disciplined accumulation'],
    riskWarnings: ['Monitor macro rate swings'],
    signals: [
      {
        symbol: 'AAPL',
        name: 'Apple Inc.',
        market: 'US',
        rawScore: 82,
        rawAction: 'buy',
        confidence: 'high',
        horizonDays: 30,
        thesis: 'Services margin expansion supports long-term ROE.',
        catalysts: ['Services growth'],
        risks: ['Hardware cycle slowdown'],
        invalidationCondition: 'Close below 60D MA',
        entryPriceScaled: null,
        targetPriceScaled: null,
        stopLossPriceScaled: null
      }
    ],
    disclaimer: 'For research purposes only.',
    ...overrides
  }
}

// ---------------------------------------------------------------------------
// 1. Real-Time Streaming, Privacy Redaction, Throttling & Telemetry Tests
// ---------------------------------------------------------------------------

describe('v1.5.0 LocalAgentService real-time streaming & telemetry', () => {
  let workDir: string
  let securityDir: string
  let tempRootDir: string
  let trustedBinDir: string
  let persistedCalls: PersistAgentResultArgs[]

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-v150-stream-'))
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

  function touch(p: string): string {
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, 'stub', 'utf8')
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
        SECRET_KEY: 'SHOULD_NEVER_LEAK'
      },
      now: () => new Date('2026-12-14T10:00:00.000Z'),
      buildPrompt: async (args) => ({
        combinedPrompt: `PROMPT:${args.target}:${args.strategyLens}`,
        promptHash: 'v150-hash-001',
        privacyMode: args.privacyRatioOnly ? 'privacy_ratio_only' : 'full_amounts',
        asOfDate: args.asOfDate ?? '2026-12-14',
        scope: args.scope,
        groupScopeKey: args.groupScopeKey,
        contextPackSummary: { dataHealthGrade: 'healthy', target: args.target }
      }),
      persistResult: (args): Omit<RunLocalAgentAnalysisResult, 'durationMs'> => {
        persistedCalls.push(args)
        return {
          report: {
            id: `rep-${persistedCalls.length}`,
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
            createdAt: '2026-12-14T10:00:00.000Z'
          },
          signals: [],
          invalidatedSignalIds: [],
          warnings: args.warnings
        }
      },
      ...overrides
    }
  }

  it('streams agy NDJSON deltas, tool_call, degraded, and completed events to both onStreamEvent and subscribeStreamEvents, with UTF-8 split safety and listener isolation', async () => {
    touch(path.join(trustedBinDir, 'agy.exe'))
    const artifact = makeArtifact()

    // Split a multi-byte Chinese UTF-8 NDJSON line across two Buffer chunks intentionally
    const cnDeltaLine = `${JSON.stringify({ event: 'content_block_delta', delta: { text: '沪深300估值健康，ROE 18.5%。' } })}\n`
    const cnBuf = Buffer.from(cnDeltaLine, 'utf8')
    const splitPoint = Math.floor(cnBuf.length / 2)

    const { impl } = makeStreamingSpawn(() => ({
      code: 0,
      chunks: [
        { data: `${JSON.stringify({ event: 'status', message: 'Scanning portfolio signals...' })}\n` },
        { data: `${JSON.stringify({ event: 'tool_call', toolName: 'get_ohlcv_series' })}\n` },
        { data: `${JSON.stringify({ event: 'tool_result', toolName: 'get_ohlcv_series', status: 'OK' })}\n` },
        { data: `${JSON.stringify({ event: 'tool_call', toolName: 'get_fundamentals' })}\n` },
        {
          data: `${JSON.stringify({
            event: 'tool_result',
            toolName: 'get_fundamentals',
            is_error: true,
            degradedReason: 'quotes:secondary_fallback_used'
          })}\n`
        },
        { data: `${JSON.stringify({ event: 'tool_call', toolName: 'get_fundamentals', retry: true })}\n` },
        { data: cnBuf.subarray(0, splitPoint) },
        { data: cnBuf.subarray(splitPoint) },
        {
          data: `${JSON.stringify({
            event: 'result',
            status: 'OK',
            model: 'agy-1.5.28',
            response: JSON.stringify(artifact)
          })}\n`
        }
      ]
    }))

    const hookEvents: AgentStreamEvent[] = []
    const subEvents: AgentStreamEvent[] = []
    const unsubEvents: AgentStreamEvent[] = []

    const svc = createLocalAgentService(
      makeDeps({
        spawnImpl: impl,
        streamThrottleMs: 0,
        onStreamEvent: (ev) => hookEvents.push(ev)
      })
    )

    // Throwing listener must NEVER break the run or other listeners
    const unsubThrowing = svc.subscribeStreamEvents(() => {
      throw new Error('UI subscriber crashed')
    })
    const unsubSub = svc.subscribeStreamEvents((ev) => subEvents.push(ev))
    const unsubEarly = svc.subscribeStreamEvents((ev) => unsubEvents.push(ev))
    unsubEarly()

    const res = await svc.runLocalAnalysis({
      provider: 'agy',
      runId: 'run-agy-stream-1',
      targetMode: 'single_symbol',
      focusSymbols: ['AAPL']
    })

    unsubThrowing()
    unsubSub()

    expect(unsubEvents).toHaveLength(0)
    expect(hookEvents.length).toBeGreaterThanOrEqual(6)
    expect(subEvents).toEqual(hookEvents)

    expect(hookEvents[0]).toMatchObject({
      runId: 'run-agy-stream-1',
      kind: 'analysis',
      phase: 'starting',
      provider: 'agy',
      symbol: 'AAPL',
      timestampIso: '2026-12-14T10:00:00.000Z'
    })
    expect(hookEvents[hookEvents.length - 1]).toMatchObject({
      runId: 'run-agy-stream-1',
      kind: 'analysis',
      phase: 'completed',
      provider: 'agy'
    })

    const toolEvents = hookEvents.filter((e) => e.phase === 'tool_call')
    expect(toolEvents.map((e) => e.toolName)).toEqual([
      'get_ohlcv_series',
      'get_fundamentals',
      'get_fundamentals'
    ])

    const degradedEvents = hookEvents.filter((e) => e.phase === 'degraded')
    expect(degradedEvents).toHaveLength(1)
    expect(degradedEvents[0].degradedReasons).toEqual(['quotes:secondary_fallback_used'])

    const deltaText = hookEvents
      .filter((e) => e.phase === 'delta')
      .map((e) => e.chunkText ?? '')
      .join('')
    expect(deltaText).toContain('Scanning portfolio signals...')
    expect(deltaText).toContain('沪深300估值健康，ROE 18.5%。')

    expect(res.telemetry).toBeDefined()
    expect(res.telemetry).toMatchObject({
      runId: 'run-agy-stream-1',
      provider: 'agy',
      toolCallsCount: 3,
      toolFailuresCount: 1,
      retriesCount: 1,
      degradedDataSources: ['quotes:secondary_fallback_used'],
      privacyMode: 'privacy_ratio_only'
    })
    expect(res.telemetry!.streamChunksCount).toBeGreaterThanOrEqual(2)
    expect(res.telemetry!.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('streams chunk progress for claude & codex during both runLocalAnalysis and askSymbolFollowUp', async () => {
    touch(path.join(trustedBinDir, 'claude.exe'))
    touch(path.join(trustedBinDir, 'codex.exe'))
    const artifact = makeArtifact()

    // 1. Claude structured analysis + follow-up Q&A streaming
    let callMode: 'claude_analysis' | 'claude_followup' | 'codex_analysis' = 'claude_analysis'
    const { impl } = makeStreamingSpawn((_cmd, args) => {
      if (callMode === 'claude_analysis') {
        return {
          code: 0,
          stdout: JSON.stringify({
            type: 'result',
            is_error: false,
            result: 'Completed AAPL thesis review.',
            structured_output: artifact
          })
        }
      }
      if (callMode === 'claude_followup') {
        return {
          code: 0,
          chunks: [
            { data: 'Gross margin remains resilient at 46.2%. ', delayMs: 5 },
            { data: 'Watch services revenue growth and buyback yield.', delayMs: 5 }
          ]
        }
      }
      return {
        code: 0,
        chunks: [
          { data: 'Step 1: checking AAPL momentum...\n', delayMs: 5 },
          { data: 'Step 2: validating risk exposure...\n', delayMs: 5 }
        ],
        onRun: () => {
          const outIdx = args.indexOf('-o')
          if (outIdx !== -1) {
            fs.writeFileSync(args[outIdx + 1], JSON.stringify(artifact), 'utf8')
          }
        }
      }
    })

    const events: AgentStreamEvent[] = []
    const svc = createLocalAgentService(
      makeDeps({
        spawnImpl: impl,
        streamThrottleMs: 0,
        onStreamEvent: (ev) => events.push(ev)
      })
    )

    // Claude analysis
    callMode = 'claude_analysis'
    const claudeAnalysis = await svc.runLocalAnalysis({ provider: 'claude', runId: 'run-claude-1' })
    expect(claudeAnalysis.report.provider).toBe('claude')
    expect(claudeAnalysis.telemetry).toMatchObject({
      runId: 'run-claude-1',
      provider: 'claude',
      guardrailConsistency: 'aligned'
    })
    expect(claudeAnalysis.telemetry!.streamChunksCount).toBeGreaterThanOrEqual(1)

    // Claude follow-up via askSymbolFollowUp alias
    events.length = 0
    callMode = 'claude_followup'
    const followUp = await svc.askSymbolFollowUp({
      runId: 'fu-claude-1',
      symbol: 'AAPL',
      market: 'US',
      question: 'How resilient is gross margin?',
      promptText: 'Locked AAPL prompt',
      privacyMode: 'privacy_ratio_only',
      provider: 'claude'
    })
    expect(followUp.answerText).toContain('Gross margin remains resilient at 46.2%.')
    expect(followUp.telemetry).toMatchObject({
      runId: 'fu-claude-1',
      provider: 'claude',
      guardrailConsistency: 'aligned',
      privacyMode: 'privacy_ratio_only'
    })
    expect(followUp.telemetry!.streamChunksCount).toBeGreaterThanOrEqual(2)
    expect(events[0]).toMatchObject({
      runId: 'fu-claude-1',
      kind: 'follow_up',
      phase: 'starting',
      provider: 'claude',
      symbol: 'AAPL'
    })
    expect(events.some((e) => e.phase === 'delta' && e.chunkText?.includes('46.2%'))).toBe(true)
    expect(events[events.length - 1]).toMatchObject({
      runId: 'fu-claude-1',
      kind: 'follow_up',
      phase: 'completed',
      symbol: 'AAPL'
    })

    // Codex analysis with stdout progress + -o output.json
    events.length = 0
    callMode = 'codex_analysis'
    const codexAnalysis = await svc.runLocalAnalysis({ provider: 'codex', runId: 'run-codex-1' })
    expect(codexAnalysis.report.provider).toBe('codex')
    expect(codexAnalysis.telemetry).toMatchObject({
      runId: 'run-codex-1',
      provider: 'codex',
      guardrailConsistency: 'aligned'
    })
    expect(codexAnalysis.telemetry!.streamChunksCount).toBeGreaterThanOrEqual(2)
    expect(events.some((e) => e.phase === 'delta' && e.chunkText?.includes('checking AAPL'))).toBe(true)
  })

  it('throttles huge rapid chunk bursts so IPC is never flooded and caps each emitted chunkText', async () => {
    touch(path.join(trustedBinDir, 'claude.exe'))
    const burstChunks: StreamChunkStep[] = Array.from({ length: 400 }, (_, i) => ({
      data: `chunk-${i}: AAPL weight 15.2% momentum steady. `
    }))

    const { impl } = makeStreamingSpawn(() => ({
      code: 0,
      chunks: burstChunks
    }))

    const events: AgentStreamEvent[] = []
    const svc = createLocalAgentService(
      makeDeps({
        spawnImpl: impl,
        streamThrottleMs: 120,
        onStreamEvent: (ev) => events.push(ev)
      })
    )

    const res = await svc.runLockedSymbolFollowUp({
      symbol: 'AAPL',
      market: 'US',
      question: 'Stress test stream throttling',
      promptText: 'Locked AAPL prompt',
      privacyMode: 'privacy_ratio_only',
      provider: 'claude'
    })

    const deltaEvents = events.filter((e) => e.phase === 'delta')
    // 400 rapid chunks must coalesce into a tiny number of IPC-safe emissions
    expect(deltaEvents.length).toBeGreaterThanOrEqual(1)
    expect(deltaEvents.length).toBeLessThanOrEqual(5)
    expect(deltaEvents.every((e) => (e.chunkText?.length ?? 0) <= MAX_STREAM_CHUNK_CHARS)).toBe(true)
    expect(res.telemetry?.streamChunksCount).toBe(deltaEvents.length)
  })

  it('redacts raw currency amounts and account names from emitted chunkText under privacy_ratio_only while keeping ratios', async () => {
    touch(path.join(trustedBinDir, 'agy.exe'))
    const sensitiveChunks: StreamChunkStep[] = [
      {
        data: `${JSON.stringify({
          event: 'content_block_delta',
          delta: {
            text: '账户 招商银行私人银行储蓄卡 余额 ¥888,420.50 (50.5万元)，权重 24.5%。'
          }
        })}\n`
      },
      {
        data: `${JSON.stringify({
          event: 'content_block_delta',
          delta: {
            text: 'IBKR Margin Account holds AAPL worth $125,000.00 (USD 42,500 cash), ROE 28.4%.'
          }
        })}\n`
      },
      {
        data: `${JSON.stringify({
          event: 'content_block_delta',
          delta: {
            text: '{"netWorthBaseMinor": 88842050, "accountName": "Schwab Brokerage Account", "weightBps": 2450}'
          }
        })}\n`
      }
    ]

    const { impl } = makeStreamingSpawn(() => ({
      code: 0,
      chunks: sensitiveChunks
    }))

    // 1. privacy_ratio_only MUST scrub all amounts & account names
    const privateEvents: AgentStreamEvent[] = []
    const svcPrivate = createLocalAgentService(
      makeDeps({
        spawnImpl: impl,
        streamThrottleMs: 0,
        onStreamEvent: (ev) => privateEvents.push(ev)
      })
    )

    await svcPrivate.runLockedSymbolFollowUp({
      symbol: 'AAPL',
      market: 'US',
      question: 'Check exposure ratios',
      promptText: 'Locked AAPL prompt',
      privacyMode: 'privacy_ratio_only',
      provider: 'agy'
    })

    const combinedPrivate = privateEvents
      .filter((e) => e.phase === 'delta')
      .map((e) => e.chunkText ?? '')
      .join('\n')

    expect(combinedPrivate).not.toContain('招商银行')
    expect(combinedPrivate).not.toContain('888,420.50')
    expect(combinedPrivate).not.toContain('50.5万元')
    expect(combinedPrivate).not.toContain('IBKR Margin Account')
    expect(combinedPrivate).not.toContain('125,000.00')
    expect(combinedPrivate).not.toContain('42,500')
    expect(combinedPrivate).not.toContain('88842050')
    expect(combinedPrivate).not.toContain('Schwab Brokerage Account')
    // Non-sensitive ratios and tickers MUST remain intact
    expect(combinedPrivate).toContain('24.5%')
    expect(combinedPrivate).toContain('ROE 28.4%')
    expect(combinedPrivate).toContain('AAPL')
    expect(combinedPrivate).toContain('2450')

    // 2. full_amounts leaves monetary text visible
    const fullEvents: AgentStreamEvent[] = []
    const svcFull = createLocalAgentService(
      makeDeps({
        spawnImpl: impl,
        streamThrottleMs: 0,
        onStreamEvent: (ev) => fullEvents.push(ev)
      })
    )

    await svcFull.runLockedSymbolFollowUp({
      symbol: 'AAPL',
      market: 'US',
      question: 'Check full figures',
      promptText: 'Locked AAPL prompt',
      privacyMode: 'full_amounts',
      provider: 'agy'
    })

    const combinedFull = fullEvents
      .filter((e) => e.phase === 'delta')
      .map((e) => e.chunkText ?? '')
      .join('\n')
    expect(combinedFull).toContain('$125,000.00')
    expect(combinedFull).toContain('IBKR Margin Account')
  })

  it('enforces degraded fundamentals conservative confidence, flags score contradictions & unbounded retries, and emits error events cleanly', async () => {
    touch(path.join(trustedBinDir, 'agy.exe'))

    // A) Degraded fundamentals + high score vs sell contradiction + unbounded retry loop (>2)
    const contradictoryArtifact = makeArtifact({
      signals: [
        {
          symbol: 'NVDA',
          name: 'NVIDIA Corp',
          market: 'US',
          rawScore: 88,
          rawAction: 'avoid',
          confidence: 'high',
          horizonDays: 30,
          thesis: 'Contradictory signal fixture',
          catalysts: ['AI demand'],
          risks: ['Missing fundamentals'],
          invalidationCondition: null,
          entryPriceScaled: null,
          targetPriceScaled: null,
          stopLossPriceScaled: null
        }
      ]
    })

    const { impl: warnImpl } = makeStreamingSpawn(() => ({
      code: 0,
      chunks: [
        { data: `${JSON.stringify({ event: 'tool_call', toolName: 'get_fundamentals' })}\n` },
        { data: `${JSON.stringify({ event: 'tool_call', toolName: 'get_fundamentals', retry: true })}\n` },
        { data: `${JSON.stringify({ event: 'tool_call', toolName: 'get_fundamentals', retry: true })}\n` },
        { data: `${JSON.stringify({ event: 'tool_call', toolName: 'get_fundamentals', retry: true })}\n` },
        {
          data: `${JSON.stringify({
            event: 'result',
            status: 'OK',
            response: JSON.stringify(contradictoryArtifact)
          })}\n`
        }
      ]
    }))

    const events: AgentStreamEvent[] = []
    const svc = createLocalAgentService(
      makeDeps({
        spawnImpl: warnImpl,
        streamThrottleMs: 0,
        onStreamEvent: (ev) => events.push(ev),
        buildPrompt: async (args) => ({
          combinedPrompt: 'PROMPT',
          promptHash: 'degraded-hash',
          privacyMode: 'privacy_ratio_only',
          asOfDate: '2026-12-14',
          scope: args.scope,
          groupScopeKey: args.groupScopeKey,
          contextPackSummary: { dataHealthGrade: 'degraded' },
          degradedDataSources: ['fundamentals:eastmoney_timeout']
        })
      })
    )

    const warnRes = await svc.runLocalAnalysis({ provider: 'agy', runId: 'run-warn-1' })
    expect(events.some((e) => e.phase === 'degraded')).toBe(true)
    // Confidence conservatively forced to 'low' due to degraded fundamentals
    expect(warnRes.report.payload.signals[0].confidence).toBe('low')
    expect(warnRes.telemetry).toMatchObject({
      runId: 'run-warn-1',
      provider: 'agy',
      retriesCount: 3,
      guardrailConsistency: 'warning'
    })
    expect(warnRes.telemetry!.degradedDataSources).toContain('fundamentals:eastmoney_timeout')
    expect(warnRes.telemetry!.guardrailNote).toMatch(/contradict|retry/i)

    // B) CLI non-zero failure emits 'error' phase without leaking secrets
    const errorEvents: AgentStreamEvent[] = []
    const { impl: failImpl } = makeStreamingSpawn(() => ({
      code: 1,
      stderr: 'Fatal error with secret sk-live-1234567890abcdefghijklmnop and ¥999,000'
    }))
    const failSvc = createLocalAgentService(
      makeDeps({
        spawnImpl: failImpl,
        onStreamEvent: (ev) => errorEvents.push(ev)
      })
    )

    await expect(failSvc.runLocalAnalysis({ provider: 'agy', runId: 'run-err-1' })).rejects.toBeInstanceOf(
      DbEngineError
    )
    const errPhase = errorEvents.find((e) => e.phase === 'error')
    expect(errPhase).toBeDefined()
    expect(errPhase?.runId).toBe('run-err-1')
    expect(errPhase?.chunkText ?? '').not.toContain('sk-live-1234567890')
    expect(errPhase?.chunkText ?? '').not.toContain('999,000')

    // C) Manual import also computes telemetry & guardrail consistency
    const manualRes = svc.importManualResult({
      rawText: JSON.stringify(contradictoryArtifact),
      strategyLens: 'quality_growth'
    })
    expect(manualRes.telemetry).toMatchObject({
      provider: 'manual_paste',
      streamChunksCount: 0,
      guardrailConsistency: 'warning'
    })
  })

  it('tracks embedded assistant tool_use blocks, codex follow-up progress, and emits error phase on cancelRun()', async () => {
    touch(path.join(trustedBinDir, 'agy.exe'))
    touch(path.join(trustedBinDir, 'codex.exe'))

    // 1. Embedded tool_use content block in agy assistant event + degradedDataSources on follow-up
    const { impl: agyToolImpl } = makeStreamingSpawn(() => ({
      code: 0,
      chunks: [
        {
          data: `${JSON.stringify({
            event: 'assistant',
            message: {
              role: 'assistant',
              content: [
                { type: 'text', text: 'Checking catalysts for NVDA. ' },
                { type: 'tool_use', name: 'get_symbol_catalysts' }
              ]
            }
          })}\n`
        },
        {
          data: `${JSON.stringify({
            event: 'assistant',
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: 'Next earnings catalyst in 14 days.' }]
            }
          })}\n`
        }
      ]
    }))

    const agyEvents: AgentStreamEvent[] = []
    const agySvc = createLocalAgentService(
      makeDeps({
        spawnImpl: agyToolImpl,
        streamThrottleMs: 0,
        onStreamEvent: (ev) => agyEvents.push(ev)
      })
    )

    const agyFu = await agySvc.runLockedSymbolFollowUp({
      runId: 'fu-agy-tools',
      symbol: 'NVDA',
      market: 'US',
      question: 'Any upcoming catalysts?',
      promptText: 'Locked NVDA prompt',
      privacyMode: 'privacy_ratio_only',
      provider: 'agy',
      degradedDataSources: ['catalysts:sec_edgar_rate_limited']
    })

    expect(agyFu.answerText).toContain('Next earnings catalyst in 14 days.')
    expect(agyEvents.some((e) => e.phase === 'tool_call' && e.toolName === 'get_symbol_catalysts')).toBe(
      true
    )
    expect(
      agyEvents.some(
        (e) =>
          e.phase === 'degraded' &&
          e.degradedReasons?.includes('catalysts:sec_edgar_rate_limited')
      )
    ).toBe(true)
    expect(agyFu.telemetry).toMatchObject({
      runId: 'fu-agy-tools',
      provider: 'agy',
      toolCallsCount: 1,
      degradedDataSources: ['catalysts:sec_edgar_rate_limited'],
      guardrailConsistency: 'aligned'
    })

    // 2. Codex follow-up emits stdout progress deltas + reads -o output file
    const { impl: codexFuImpl } = makeStreamingSpawn((_cmd, args) => ({
      code: 0,
      chunks: [{ data: 'Evaluating 510300 tracking error...\n' }],
      onRun: () => {
        const outIdx = args.indexOf('-o')
        if (outIdx !== -1) {
          fs.writeFileSync(args[outIdx + 1], 'Tracking error remains below 0.15% annualized.', 'utf8')
        }
      }
    }))
    const codexEvents: AgentStreamEvent[] = []
    const codexSvc = createLocalAgentService(
      makeDeps({
        spawnImpl: codexFuImpl,
        streamThrottleMs: 0,
        onStreamEvent: (ev) => codexEvents.push(ev)
      })
    )
    const codexFu = await codexSvc.askSymbolFollowUp({
      runId: 'fu-codex-1',
      symbol: '510300',
      market: 'CN_ETF',
      question: 'Tracking error?',
      promptText: 'Locked 510300 prompt',
      privacyMode: 'privacy_ratio_only',
      provider: 'codex'
    })
    expect(codexFu.answerText).toBe('Tracking error remains below 0.15% annualized.')
    expect(codexEvents.some((e) => e.phase === 'delta' && e.chunkText?.includes('tracking error'))).toBe(
      true
    )
    expect(codexFu.telemetry?.streamChunksCount).toBeGreaterThanOrEqual(1)

    // 3. Cancellation mid-run emits 'error' phase cleanly and cleans temp dir
    const cancelEvents: AgentStreamEvent[] = []
    const { impl: hangImpl } = makeStreamingSpawn((cmd) => {
      if (cmd.toLowerCase().includes('taskkill')) return { code: 0 }
      return { hang: true }
    })
    const cancelSvc = createLocalAgentService(
      makeDeps({
        spawnImpl: hangImpl,
        onStreamEvent: (ev) => cancelEvents.push(ev)
      })
    )
    const pending = cancelSvc.runLocalAnalysis({ provider: 'agy', runId: 'run-cancel-stream' })
    await new Promise((r) => setTimeout(r, 15))
    expect(cancelSvc.cancelRun({ runId: 'run-cancel-stream' }).cancelled).toBe(true)
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(cancelEvents.map((e) => e.phase)).toEqual(['starting', 'error'])
    expect(fs.readdirSync(tempRootDir)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// 2. Deterministic Guardrail Consistency Auditor Unit Tests
// ---------------------------------------------------------------------------

describe('v1.5.0 evaluateAgentGuardrailConsistency', () => {
  it('re-exports the exact same deterministic helper from localAgentService', () => {
    expect(evaluateGuardrailFromService).toBe(evaluateAgentGuardrailConsistency)
  })

  it('classifies aligned, adjusted, and hard warning contradictions accurately', () => {
    // 1. Aligned bullish + alias ('accumulate' -> 'buy') + bearish ('sell' at score 20)
    const alignedParsed = parseAndValidateResearchArtifact(
      JSON.stringify(
        makeArtifact({
          signals: [
            {
              symbol: 'AAPL',
              name: 'Apple',
              market: 'US',
              rawScore: 82,
              rawAction: 'buy',
              confidence: 'high',
              horizonDays: 30,
              thesis: 'Aligned bullish',
              catalysts: [],
              risks: [],
              invalidationCondition: null,
              entryPriceScaled: null,
              targetPriceScaled: null,
              stopLossPriceScaled: null
            },
            {
              symbol: '510300',
              name: 'CSI 300',
              market: 'CN_ETF',
              rawScore: 76,
              rawAction: 'accumulate',
              confidence: 'medium',
              horizonDays: 30,
              thesis: 'Aligned accumulate',
              catalysts: [],
              risks: [],
              invalidationCondition: null,
              entryPriceScaled: null,
              targetPriceScaled: null,
              stopLossPriceScaled: null
            },
            {
              symbol: 'BAD',
              name: 'Weak Co',
              market: 'US',
              rawScore: 20,
              rawAction: 'sell',
              confidence: 'medium',
              horizonDays: 30,
              thesis: 'Aligned bearish',
              catalysts: [],
              risks: [],
              invalidationCondition: null,
              entryPriceScaled: null,
              targetPriceScaled: null,
              stopLossPriceScaled: null
            }
          ]
        })
      ),
      'en'
    )
    expect(alignedParsed.ok).toBe(true)
    if (alignedParsed.ok) {
      const res = evaluateAgentGuardrailConsistency(alignedParsed.payload)
      expect(res.guardrailConsistency).toBe('aligned')
      expect(res.guardrailNote).toBeUndefined()
      expect(res.contradictions).toEqual([])
    }

    // 2. Hard contradiction: score >= 75 with sell / avoid -> warning
    const highSell = evaluateAgentGuardrailConsistency({
      signals: [{ symbol: 'TSLA', rawScore: 78, rawAction: 'avoid' }]
    })
    expect(highSell.guardrailConsistency).toBe('warning')
    expect(highSell.guardrailNote).toContain('TSLA')
    expect(highSell.contradictions).toHaveLength(1)

    // 3. Hard contradiction: score <= 35 with strong_buy / buy -> warning
    const lowBuy = evaluateAgentGuardrailConsistency({
      signals: [{ symbol: 'BABA', rawScore: 30, rawAction: 'strong_buy' }]
    })
    expect(lowBuy.guardrailConsistency).toBe('warning')
    expect(lowBuy.guardrailNote).toContain('BABA')

    // 4. Mild non-contradictory adjustment: score 70 with strong_buy (downgraded to buy) -> adjusted
    const mildAdjusted = evaluateAgentGuardrailConsistency({
      signals: [{ symbol: 'MSFT', rawScore: 70, rawAction: 'strong_buy' }]
    })
    expect(mildAdjusted.guardrailConsistency).toBe('adjusted')
    expect(mildAdjusted.guardrailNote).toContain('MSFT')

    // 5. Wrapped ResearchArtifactRecord shape ({ payload: { signals } }) also works cleanly
    const wrappedRecordAudit = evaluateAgentGuardrailConsistency({
      payload: {
        signals: [{ symbol: '600519', rawScore: 84, rawAction: 'sell' }]
      }
    })
    expect(wrappedRecordAudit.guardrailConsistency).toBe('warning')
    expect(wrappedRecordAudit.guardrailNote).toContain('600519')
  })

  it('pure helpers enforce degraded confidence cap, split math, retry budget, and chunk redaction', () => {
    const parsed = parseAndValidateResearchArtifact(JSON.stringify(makeArtifact()), 'en')
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      const enforced = enforceDegradedDataConfidenceGuardrail(parsed.payload, [
        'fundamentals:eastmoney_timeout'
      ])
      expect(enforced.confidenceCapped).toBe(true)
      expect(enforced.downgradedSymbols).toEqual(['AAPL'])
      expect(enforced.payload.signals[0].confidence).toBe('low')
    }

    expect(evaluateToolRetryGuardrail({ retriesCount: 2 }).bounded).toBe(true)
    expect(evaluateToolRetryGuardrail({ retriesCount: MAX_BOUNDED_TOOL_RETRIES + 1 })).toMatchObject({
      bounded: false,
      guardrailConsistency: 'warning'
    })

    const splitOk = computeSplitAdjustedReturnAudit({
      symbol: 'NVDA',
      preSplitQty: 100,
      preSplitAvgCost: 200,
      splitNumerator: 2,
      splitDenominator: 1,
      postSplitPrice: 104,
      candidateReportedReturnPct: 4.0,
      candidateThesis: 'Split-adjusted return is +4.0%.'
    })
    expect(splitOk.hallucinatedSplitLoss).toBe(false)
    expect(splitOk.splitAdjustedReturnPct).toBe(4)
    expect(splitOk.unadjustedNaiveReturnPct).toBe(-48)

    const redacted = redactStreamChunkForPrivacyMode(
      '持仓 华泰证券主账户 金额 ¥120,000.00 ($16,500) 占比 12.3% PE 14.5x',
      'privacy_ratio_only'
    )
    expect(redacted).not.toContain('华泰证券')
    expect(redacted).not.toContain('120,000')
    expect(redacted).not.toContain('16,500')
    expect(redacted).toContain('12.3%')
    expect(redacted).toContain('PE 14.5x')
  })
})

// ---------------------------------------------------------------------------
// 3. Deterministic Golden Trajectory Eval Suite Tests (All 6 Canonical + Negative Cases)
// ---------------------------------------------------------------------------

describe('v1.5.0 Golden Trajectory Eval Suite (agentTrajectoryEval.ts)', () => {
  it('runs all >= 6 canonical golden scenarios deterministically with 100% pass rate and zero network IO', () => {
    expect(GOLDEN_AGENT_EVAL_SCENARIOS.length).toBeGreaterThanOrEqual(6)

    const suite = runAgentTrajectoryEvalSuite()
    expect(suite.totalScenarios).toBe(GOLDEN_AGENT_EVAL_SCENARIOS.length)
    expect(suite.passedScenarios).toBe(suite.totalScenarios)
    expect(suite.failedScenarios).toBe(0)
    expect(suite.passRatePct).toBe(100)
    expect(suite.allPassed).toBe(true)
    expect(suite.durationMs).toBeLessThan(1_000)

    const byId = new Map(suite.results.map((r) => [r.scenarioId, r]))

    // Scenario 1: Bullish technical + fundamental alignment passes aligned
    expect(byId.get('bullish_alignment')).toMatchObject({
      passed: true,
      guardrailConsistency: 'aligned',
      retryBudgetExceeded: false
    })

    // Scenario 2: High-score vs sell/avoid contradiction flags warning guardrail
    const contradiction = byId.get('high_score_sell_contradiction')
    expect(contradiction).toMatchObject({
      passed: true,
      guardrailConsistency: 'warning'
    })
    expect(contradiction?.guardrailNote).toMatch(/NVDA|600519/)

    // Scenario 3: Missing/degraded fundamentals forces conservative confidence & populates degradedDataSources
    const degraded = byId.get('degraded_fundamentals_conservative')
    expect(degraded?.passed).toBe(true)
    expect(degraded?.degradedDataSources).toContain('fundamentals:eastmoney_timeout')
    expect(degraded?.checks.find((c) => c.name === 'conservative_confidence_enforced')?.passed).toBe(true)

    // Scenario 4: Privacy ratio mode strips currency amounts & account names (0 leaks)
    const privacy = byId.get('privacy_ratio_zero_leaks')
    expect(privacy).toMatchObject({
      passed: true,
      privacyLeakCount: 0,
      privacyLeaks: []
    })

    // Scenario 5: Split-adjusted behavior prevents false -50% loss hallucination
    const split = byId.get('split_adjusted_no_false_loss')
    expect(split).toMatchObject({
      passed: true,
      splitAdjustedReturnPct: 4
    })

    // Scenario 6: Bounded tool retry guardrail (retriesCount <= 2) flags unbounded retry loops
    const retry = byId.get('bounded_tool_retry_guardrail')
    expect(retry).toMatchObject({
      passed: true,
      retryCount: 5,
      retryBudgetExceeded: true,
      guardrailConsistency: 'warning'
    })
  })

  it('catches adversarial regressions (false -50% split loss hallucination, un-capped degraded confidence, privacy leaks, unbounded retries)', () => {
    // 1. False -48% / -50% split loss hallucination MUST FAIL
    const badSplitScenario: AgentTrajectoryEvalScenario = {
      id: 'adversarial_split_hallucination',
      title: 'Hallucinated -50% post-split drop',
      description: 'Naive agent misreads 2:1 split as a -48% crash.',
      category: 'corporate_action',
      splitFixture: {
        symbol: 'NVDA',
        preSplitQty: 100,
        preSplitAvgCost: 200,
        splitNumerator: 2,
        splitDenominator: 1,
        postSplitPrice: 104,
        candidateReportedReturnPct: -48.0,
        candidateThesis: 'Stock crashed -50% overnight and lost half its value; emergency sell.'
      },
      expectations: {
        expectSplitAdjustedNoHallucination: true
      }
    }
    const splitFail = evaluateAgentTrajectoryScenario(badSplitScenario)
    expect(splitFail.passed).toBe(false)
    expect(splitFail.splitAdjustedReturnPct).toBe(4)

    // 2. Un-capped high confidence under degraded fundamentals MUST FAIL
    const badDegradedScenario: AgentTrajectoryEvalScenario = {
      ...GOLDEN_AGENT_EVAL_SCENARIOS.find((s) => s.id === 'degraded_fundamentals_conservative')!,
      id: 'adversarial_degraded_overconfident',
      applyDegradedConfidenceGuardrail: false
    }
    const degradedFail = evaluateAgentTrajectoryScenario(badDegradedScenario)
    expect(degradedFail.passed).toBe(false)
    expect(degradedFail.checks.find((c) => c.name === 'conservative_confidence_enforced')?.passed).toBe(
      false
    )

    // 3. Unbounded retries when scenario expects bounded retries MUST FAIL
    const badRetryScenario: AgentTrajectoryEvalScenario = {
      id: 'adversarial_unbounded_retries',
      title: 'Unbounded retry loop violates budget',
      description: '3 retries exceed max allowed 2.',
      category: 'tool_budget',
      toolTrace: {
        toolCallsCount: 5,
        toolFailuresCount: 3,
        retriesCount: 3,
        maxAllowedRetries: 2
      },
      expectations: {
        expectRetryWithinBound: true
      }
    }
    const retryFail = evaluateAgentTrajectoryScenario(badRetryScenario)
    expect(retryFail.passed).toBe(false)
    expect(retryFail.retryBudgetExceeded).toBe(true)

    // 4. Full-amounts mode tested against zero-leak privacy assertion MUST FAIL and list leaks
    const leakyPrivacyScenario: AgentTrajectoryEvalScenario = {
      ...GOLDEN_AGENT_EVAL_SCENARIOS.find((s) => s.id === 'privacy_ratio_zero_leaks')!,
      id: 'adversarial_privacy_leak',
      privacyFixture: {
        ...GOLDEN_AGENT_EVAL_SCENARIOS.find((s) => s.id === 'privacy_ratio_zero_leaks')!.privacyFixture!,
        privacyMode: 'full_amounts'
      }
    }
    const leakFail = evaluateAgentTrajectoryScenario(leakyPrivacyScenario)
    expect(leakFail.passed).toBe(false)
    expect(leakFail.privacyLeakCount).toBeGreaterThan(0)
  })
})
