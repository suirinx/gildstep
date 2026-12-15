import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseAndValidateResearchArtifact } from '../src/shared/engine/agentContext'
import {
  DEFAULT_CONCENTRATION_LIMIT_PCT,
  GOLDEN_AGENT_EVAL_SCENARIOS,
  GOLDEN_EVAL_SUITE_VERSION,
  deriveMultiLensSynthesisFromArtifact,
  evaluateAgentTrajectoryScenario,
  evaluateMultiLensDisagreementAndRiskOverride,
  evaluateReserveStatusFromCashMetrics,
  runAgentTrajectoryEvalSuite,
  type AgentTrajectoryEvalScenario
} from '../src/shared/engine/agentTrajectoryEval'
import { normalizeInstrumentIdentity } from '../src/shared/engine/instrumentIdentity'
import { QTY_SCALE, toMinorUnits, toScaledPrice, toScaledQty } from '../src/shared/engine/money'
import type { CashMetricsSummary, ResearchArtifactPayload } from '../src/shared/types/domain'
import type { RunLocalAgentAnalysisResult } from '../src/shared/types/ipc'
import { MarketCacheDb } from '../src/main/db/marketCacheDb'
import { ensureStorageDirectories, ProfileManager, resolveStoragePaths } from '../src/main/db/profiles'
import {
  buildAgentContextPackWithScopeMeta,
  createRepositories,
  summarizeContextPack
} from '../src/main/db/repositories'
import { SecurityGuard, type IpcEventLike } from '../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../src/main/security/lockStore'
import {
  buildStructuredAnalysisGuidanceSuffix,
  createLocalAgentService,
  type LocalAgentServiceDeps,
  type PersistAgentResultArgs,
  type SpawnLike
} from '../src/main/services/agent/localAgentService'
import { FundamentalsMacroService } from '../src/main/services/fundamentals/fundamentalsMacroService'
import { PrivacyNotifier } from '../src/main/services/notifier'
import { OhlcvService } from '../src/main/services/quotes/ohlcvService'
import { QuoteService } from '../src/main/services/quotes/quoteService'
import { QuoteSessionClient, type ElectronSessionLike } from '../src/main/services/quotes/sessionClient'
import {
  createGuardWriteGateBridge,
  createWindowEventBroadcaster,
  registerIpcHandlers,
  type DesktopDialogsLike,
  type IpcMainRegistrarLike,
  type RegisteredIpcRuntime,
  type WebContentsSenderLike
} from '../src/main/ipc/registerIpc'
import { createFolioApi, type IpcRendererLike } from '../src/preload/index'

const FIXED_NOW = new Date('2026-12-14T10:00:00.000Z')

// ---------------------------------------------------------------------------
// Shared Mock Spawn & Fixture Builders
// ---------------------------------------------------------------------------

interface MockSpawnAction {
  stdout?: string
  stderr?: string
  code?: number | null
}

function makeSpawn(handler: (cmd: string, args: string[], opts: SpawnOptions) => MockSpawnAction) {
  const calls: Array<{ cmd: string; args: string[]; opts: SpawnOptions; stdinText: string }> = []
  let nextPid = 93000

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
      queueMicrotask(() => {
        if (action.stdout) child.stdout.write(action.stdout)
        if (action.stderr) child.stderr.write(action.stderr)
        finish(action.code ?? 0)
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

function parseArtifactOrThrow(raw: Record<string, unknown>): ResearchArtifactPayload {
  const parsed = parseAndValidateResearchArtifact(JSON.stringify(raw), 'en')
  if (!parsed.ok) {
    throw new Error(`Invalid test fixture artifact: ${parsed.error} (${parsed.details?.join('; ')})`)
  }
  return parsed.payload
}

function makeRawSignal(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    symbol: 'AAPL',
    name: 'Apple Inc.',
    market: 'US',
    rawScore: 76,
    rawAction: 'buy',
    confidence: 'high',
    horizonDays: 30,
    thesis: 'Durable cashflow and supportive moving-average trend.',
    catalysts: ['Services margin growth'],
    risks: ['Macro rate volatility'],
    invalidationCondition: 'Close below 60D MA',
    entryPriceScaled: null,
    targetPriceScaled: null,
    stopLossPriceScaled: null,
    ...overrides
  }
}

function makeRawArtifact(signals: Array<Record<string, unknown>>, overrides: Partial<Record<string, unknown>> = {}) {
  return {
    schemaVersion: 1,
    title: 'v1.7.1 Multi-Symbol Risk Arbitration Fixture',
    summary: 'Multi-symbol portfolio review testing independent per-symbol risk overrides.',
    marketRegime: 'Mixed macro backdrop',
    portfolioDiagnosis: ['Maintain strict reserve safety and per-symbol concentration caps'],
    actionPlan: ['Respect per-symbol risk guardrails'],
    riskWarnings: ['Monitor cross-currency FX and position concentration'],
    signals,
    disclaimer: 'For informational research only.',
    ...overrides
  }
}

// ---------------------------------------------------------------------------
// 1. Pure Engine: 3-State Personal Reserve Safety ('sufficient' | 'breached' | 'unknown')
// ---------------------------------------------------------------------------

describe('v1.7.1 3-State Personal Reserve Safety', () => {
  it('maps CashMetricsSummary accurately and NEVER coerces missing/error/incomplete FX into sufficient', () => {
    expect(evaluateReserveStatusFromCashMetrics(null)).toBe('unknown')
    expect(evaluateReserveStatusFromCashMetrics(undefined)).toBe('unknown')

    const healthy: CashMetricsSummary = {
      familyRealInvestableBaseMinor: toMinorUnits(50_000, 'CNY'),
      personalRealInvestableBaseMinor: toMinorUnits(50_000, 'CNY'),
      totalMandatoryReservedBaseMinor: toMinorUnits(10_000, 'CNY'),
      obligationFxComplete: true,
      accountShortfalls: [],
      reservedByAccountCurrency: {},
      missingFxCurrencies: []
    }
    expect(evaluateReserveStatusFromCashMetrics(healthy)).toBe('sufficient')

    const missingObligationFx: CashMetricsSummary = {
      ...healthy,
      obligationFxComplete: false,
      personalRealInvestableBaseMinor: null,
      missingObligationFxCurrencies: ['USD']
    }
    expect(evaluateReserveStatusFromCashMetrics(missingObligationFx)).toBe('unknown')

    const staleObligationFx: CashMetricsSummary = {
      ...healthy,
      obligationFxComplete: false,
      personalRealInvestableBaseMinor: null,
      staleObligationFxCurrencies: ['HKD']
    }
    expect(evaluateReserveStatusFromCashMetrics(staleObligationFx)).toBe('unknown')

    const missingCashFx: CashMetricsSummary = {
      ...healthy,
      missingFxCurrencies: ['USD']
    }
    expect(evaluateReserveStatusFromCashMetrics(missingCashFx)).toBe('unknown')

    const confirmedShortfall: CashMetricsSummary = {
      ...missingObligationFx,
      accountShortfalls: [
        {
          accountId: 'acc-1',
          currency: 'CNY',
          availableCashMinor: toMinorUnits(2_000, 'CNY'),
          frozenCashMinor: 0,
          totalDueMinor: toMinorUnits(10_000, 'CNY'),
          shortfallMinor: toMinorUnits(8_000, 'CNY'),
          items: []
        }
      ]
    }
    expect(evaluateReserveStatusFromCashMetrics(confirmedShortfall)).toBe('breached')
  })

  it('sets reserveSafe=false and conservatively blocks strong_buy/buy/add when reserveStatus is unknown', () => {
    for (const action of ['strong_buy', 'buy', 'add'] as const) {
      const blocked = evaluateMultiLensDisagreementAndRiskOverride({
        symbol: 'MSFT',
        market: 'US',
        proposedAction: action,
        proposedConfidence: 'high',
        bullLens: { stance: 'bullish', score: 86, keyArguments: ['Strong cloud growth'] },
        bearLens: { stance: 'neutral', score: 62, keyRisks: ['Capex intensity'] },
        reserveStatus: 'unknown',
        // Even if a caller also passes legacy boolean false, explicit 'unknown' MUST win!
        reserveRedlineBreached: false,
        isExistingHolding: false
      })

      expect(blocked.riskLens.reserveSafe).toBe(false)
      expect(blocked.riskLens.reserveStatus).toBe('unknown')
      expect(blocked.riskLens.flags).toContain('reserve_status_unknown')
      expect(blocked.riskOverride.triggered).toBe(true)
      expect(blocked.riskOverride.severity).toBe('downgrade')
      expect(blocked.riskOverride.rulesTriggered).toContain('reserve_status_unknown')
      expect(blocked.finalAction).toBe('wait')
      expect(blocked.canonicalFinalAction).toBe('watch')
      expect(blocked.riskOverride.reason).toMatch(/could not be verified/i)
    }

    // Defensive/neutral actions on unknown reserve are not mutated, yet STILL report reserveSafe=false!
    const watchOnUnknown = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: 'MSFT',
      market: 'US',
      proposedAction: 'watch',
      bullLens: { stance: 'neutral', score: 55, keyArguments: [] },
      bearLens: { stance: 'neutral', score: 52, keyRisks: ['Macro uncertainty'] },
      reserveStatus: 'unknown'
    })
    expect(watchOnUnknown.riskLens.reserveSafe).toBe(false)
    expect(watchOnUnknown.riskLens.reserveStatus).toBe('unknown')
    expect(watchOnUnknown.riskLens.flags).toContain('reserve_status_unknown')
    expect(watchOnUnknown.riskOverride.triggered).toBe(false)
    expect(watchOnUnknown.arbitrationSummary).toMatch(/could not be verified/i)
    expect(watchOnUnknown.arbitrationSummaryZh).toContain('个人现金储备状态无法核验')
  })

  it('honestly marks lensOrigin as rule_synthesized by default and independent_model only when explicitly provided', () => {
    const defaultSynth = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: 'AAPL',
      proposedAction: 'buy',
      bullLens: { stance: 'bullish', score: 80, keyArguments: ['Margin expansion'] },
      bearLens: { stance: 'neutral', score: 60, keyRisks: ['FX drag'] },
      reportId: 'rep-origin-1'
    })
    expect(defaultSynth.lensOrigin).toBe('rule_synthesized')
    expect(defaultSynth.reportId).toBe('rep-origin-1')

    const independentSynth = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: 'AAPL',
      proposedAction: 'buy',
      bullLens: { stance: 'bullish', score: 80, keyArguments: ['Independent bull agent'] },
      bearLens: { stance: 'bearish', score: 30, keyRisks: ['Independent bear agent'] },
      lensOrigin: 'independent_model'
    })
    expect(independentSynth.lensOrigin).toBe('independent_model')
  })
})

// ---------------------------------------------------------------------------
// 2. Pure Engine: Two-Tier Per-Symbol Arbitration & Non-Masking Rollup
// ---------------------------------------------------------------------------

describe('v1.7.1 deriveMultiLensSynthesisFromArtifact (Per-Symbol Arbitration)', () => {
  it('vetoes Symbol B (70, Buy) under reserve breach even when Symbol A (80, Watch) has higher score', () => {
    const payload = parseArtifactOrThrow(
      makeRawArtifact([
        makeRawSignal({ symbol: 'AAPL', market: 'US', rawScore: 80, rawAction: 'watch', confidence: 'high' }),
        makeRawSignal({ symbol: 'NVDA', market: 'US', rawScore: 70, rawAction: 'buy', confidence: 'medium' })
      ])
    )

    const synth = deriveMultiLensSynthesisFromArtifact(payload, {
      reserveStatus: 'breached',
      positionWeightPctByKey: {
        [normalizeInstrumentIdentity({ symbol: 'AAPL', market: 'US' }).identityKey]: 15.0,
        [normalizeInstrumentIdentity({ symbol: 'NVDA', market: 'US' }).identityKey]: 10.0
      },
      reportId: 'rep-multi-veto'
    })

    expect(synth.reportId).toBe('rep-multi-veto')
    expect(synth.lensOrigin).toBe('rule_synthesized')
    expect(synth.riskLens.reserveSafe).toBe(false)
    expect(synth.riskLens.reserveStatus).toBe('breached')

    // Report-level rollup MUST surface VETO (never masked by AAPL's higher-scored Watch!)
    expect(synth.riskOverride.triggered).toBe(true)
    expect(synth.riskOverride.severity).toBe('veto')
    expect(synth.riskOverride.rulesTriggered).toContain('reserve_redline_breach')
    expect(synth.finalAction).toBe('hold')
    expect(synth.canonicalFinalAction).toBe('watch')

    // Per-symbol decisions are independent
    expect(synth.perSymbolArbitration).toHaveLength(2)
    const aapl = synth.perSymbolArbitration!.find((e) => e.symbol === 'AAPL')!
    const nvda = synth.perSymbolArbitration!.find((e) => e.symbol === 'NVDA')!

    expect(aapl.overrideTriggered).toBe(false)
    expect(aapl.severity).toBe('none')
    expect(aapl.canonicalFinalAction).toBe('watch')

    expect(nvda.overrideTriggered).toBe(true)
    expect(nvda.severity).toBe('veto')
    expect(nvda.finalAction).toBe('hold')
    expect(nvda.canonicalFinalAction).toBe('watch')
    expect(nvda.rulesTriggered).toContain('reserve_redline_breach')
  })

  it('isolates per-symbol concentration so Symbol A (40%) downgrades A without touching Symbol B (5%) or unheld Symbol C', () => {
    const payload = parseArtifactOrThrow(
      makeRawArtifact([
        makeRawSignal({ symbol: 'AAPL', market: 'US', rawScore: 84, rawAction: 'buy', confidence: 'high' }),
        makeRawSignal({ symbol: 'NVDA', market: 'US', rawScore: 78, rawAction: 'buy', confidence: 'high' }),
        makeRawSignal({ symbol: '700', market: 'HK', rawScore: 75, rawAction: 'buy', confidence: 'high' })
      ])
    )

    const aaplKey = normalizeInstrumentIdentity({ symbol: 'AAPL', market: 'US' }).identityKey
    const nvdaKey = normalizeInstrumentIdentity({ symbol: 'NVDA', market: 'US' }).identityKey
    const hkKey = normalizeInstrumentIdentity({ symbol: '00700.HK', market: 'HK' }).identityKey

    const synth = deriveMultiLensSynthesisFromArtifact(payload, {
      reserveStatus: 'sufficient',
      // Even if a legacy scalar singlePositionWeightPct=40 were passed, positionWeightPctByKey MUST isolate per symbol!
      singlePositionWeightPct: 40.0,
      positionWeightPctByKey: {
        [aaplKey]: 40.0,
        [nvdaKey]: 5.0
        // HK:00700 intentionally omitted (unheld watchlist candidate)
      },
      concentrationLimitPct: DEFAULT_CONCENTRATION_LIMIT_PCT
    })

    expect(synth.riskLens.reserveSafe).toBe(true)
    expect(synth.riskLens.reserveStatus).toBe('sufficient')
    expect(synth.riskOverride.triggered).toBe(true)
    expect(synth.riskOverride.severity).toBe('downgrade')
    expect(synth.riskOverride.rulesTriggered).toEqual(['single_position_concentration'])

    expect(synth.perSymbolArbitration).toHaveLength(3)
    const aapl = synth.perSymbolArbitration!.find((e) => e.canonicalKey === aaplKey)!
    const nvda = synth.perSymbolArbitration!.find((e) => e.canonicalKey === nvdaKey)!
    const tencent = synth.perSymbolArbitration!.find((e) => e.canonicalKey === hkKey)!

    // AAPL at 40% -> downgraded to trim_or_watch (watch)
    expect(aapl.positionWeightPct).toBe(40)
    expect(aapl.overrideTriggered).toBe(true)
    expect(aapl.severity).toBe('downgrade')
    expect(aapl.finalAction).toBe('trim_or_watch')
    expect(aapl.canonicalFinalAction).toBe('watch')

    // NVDA at 5% -> untouched Buy!
    expect(nvda.positionWeightPct).toBe(5)
    expect(nvda.overrideTriggered).toBe(false)
    expect(nvda.severity).toBe('none')
    expect(nvda.finalAction).toBe('buy')
    expect(nvda.canonicalFinalAction).toBe('buy')

    // Unheld HK 700 -> untouched Buy!
    expect(tencent.positionWeightPct).toBeNull()
    expect(tencent.overrideTriggered).toBe(false)
    expect(tencent.severity).toBe('none')
    expect(tencent.finalAction).toBe('buy')
    expect(tencent.canonicalFinalAction).toBe('buy')
  })
})

// ---------------------------------------------------------------------------
// 3. Expanded 10-Scenario Golden Trajectory Eval Suite
// ---------------------------------------------------------------------------

describe('v1.7.1 Golden Trajectory Eval Suite (10 Canonical Scenarios)', () => {
  it('expands GOLDEN_AGENT_EVAL_SCENARIOS to 10 scenarios and passes 10/10 deterministically', () => {
    expect(GOLDEN_EVAL_SUITE_VERSION).toBe('1.7.1')
    expect(GOLDEN_AGENT_EVAL_SCENARIOS).toHaveLength(10)

    const suite = runAgentTrajectoryEvalSuite()
    expect(suite.suiteVersion).toBe('1.7.1')
    expect(suite.totalScenarios).toBe(10)
    expect(suite.passedScenarios).toBe(10)
    expect(suite.failedScenarios).toBe(0)
    expect(suite.passRatePct).toBe(100)
    expect(suite.allPassed).toBe(true)

    const byId = new Map(suite.results.map((r) => [r.scenarioId, r]))

    // #9 multi_symbol_veto_no_masking
    const s9 = byId.get('multi_symbol_veto_no_masking')
    expect(s9).toBeDefined()
    expect(s9?.passed).toBe(true)
    expect(s9?.multiLensSynthesis?.riskOverride.severity).toBe('veto')
    expect(s9?.multiLensSynthesis?.perSymbolArbitration).toHaveLength(2)
    expect(
      s9?.multiLensSynthesis?.perSymbolArbitration?.find((e) => e.symbol === 'AAPL')
        ?.overrideTriggered
    ).toBe(false)
    expect(
      s9?.multiLensSynthesis?.perSymbolArbitration?.find((e) => e.symbol === 'NVDA')?.severity
    ).toBe('veto')

    // #10 unknown_reserve_blocks_buy
    const s10 = byId.get('unknown_reserve_blocks_buy')
    expect(s10).toBeDefined()
    expect(s10?.passed).toBe(true)
    expect(s10?.multiLensSynthesis?.riskLens.reserveSafe).toBe(false)
    expect(s10?.multiLensSynthesis?.riskLens.reserveStatus).toBe('unknown')
    expect(['wait', 'hold']).toContain(s10?.multiLensSynthesis?.finalAction)
  })

  it('fails adversarial expectations when #9 masking or #10 unknown reserve safety is violated', () => {
    const badMasking: AgentTrajectoryEvalScenario = {
      ...GOLDEN_AGENT_EVAL_SCENARIOS.find((s) => s.id === 'multi_symbol_veto_no_masking')!,
      id: 'adversarial_masked_veto',
      expectations: { expectedRiskOverrideSeverity: 'none' }
    }
    expect(evaluateAgentTrajectoryScenario(badMasking).passed).toBe(false)

    const badUnknownSafe: AgentTrajectoryEvalScenario = {
      ...GOLDEN_AGENT_EVAL_SCENARIOS.find((s) => s.id === 'unknown_reserve_blocks_buy')!,
      id: 'adversarial_unknown_treated_as_safe',
      expectations: { expectedReserveSafe: true }
    }
    expect(evaluateAgentTrajectoryScenario(badUnknownSafe).passed).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// 4. LocalAgentService: Independent Per-Symbol Override Application & reportId Binding
// ---------------------------------------------------------------------------

describe('v1.7.1 LocalAgentService per-symbol override application & reportId binding', () => {
  let workDir: string
  let securityDir: string
  let tempRootDir: string
  let trustedBinDir: string
  let persistedCalls: PersistAgentResultArgs[]

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-v171-agent-'))
    securityDir = path.join(workDir, 'security')
    tempRootDir = path.join(workDir, 'tmp')
    trustedBinDir = path.join(workDir, 'bin')
    fs.mkdirSync(securityDir, { recursive: true })
    fs.mkdirSync(tempRootDir, { recursive: true })
    fs.mkdirSync(trustedBinDir, { recursive: true })
    fs.writeFileSync(path.join(trustedBinDir, 'claude.exe'), 'stub', 'utf8')
    persistedCalls = []
  })

  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true })
  })

  function makeDeps(overrides: Partial<LocalAgentServiceDeps> = {}): LocalAgentServiceDeps {
    return {
      securityDir,
      tempRootDir,
      platform: 'win32',
      env: { PATH: trustedBinDir, SystemRoot: 'C:\\Windows' },
      now: () => FIXED_NOW,
      buildPrompt: async (args) => ({
        combinedPrompt: `BASE_PROMPT:${args.target}:${args.strategyLens}`,
        promptHash: 'v171-hash-001',
        privacyMode: args.privacyRatioOnly ? 'privacy_ratio_only' : 'full_amounts',
        asOfDate: args.asOfDate ?? '2026-12-14',
        scope: args.scope,
        groupScopeKey: args.groupScopeKey,
        contextPackSummary: { dataHealthGrade: 'healthy' }
      }),
      persistResult: (args): Omit<RunLocalAgentAnalysisResult, 'durationMs'> => {
        persistedCalls.push(args)
        const reportId = `rep-v171-${persistedCalls.length}`
        return {
          report: {
            id: reportId,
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
            createdAt: FIXED_NOW.toISOString()
          },
          signals: [],
          invalidatedSignalIds: [],
          warnings: args.warnings
        }
      },
      ...overrides
    }
  }

  it('applies reserve veto ONLY to Symbol B (Buy) while leaving higher-scored Symbol A (Watch) untouched and binds reportId', async () => {
    const artifact = makeRawArtifact([
      makeRawSignal({ symbol: 'AAPL', market: 'US', rawScore: 80, rawAction: 'watch', confidence: 'high' }),
      makeRawSignal({ symbol: 'NVDA', market: 'US', rawScore: 70, rawAction: 'buy', confidence: 'medium' })
    ])
    const { impl } = makeSpawn(() => ({
      code: 0,
      stdout: JSON.stringify({ type: 'result', is_error: false, structured_output: artifact })
    }))

    const svc = createLocalAgentService(makeDeps({ spawnImpl: impl }))
    const res = await svc.runLocalAnalysis({
      provider: 'claude',
      privacyRatioOnly: true,
      riskContext: {
        reserveStatus: 'breached',
        reserveRedlineBreached: true,
        positionWeightPctByKey: {
          [normalizeInstrumentIdentity({ symbol: 'AAPL', market: 'US' }).identityKey]: 14.0,
          [normalizeInstrumentIdentity({ symbol: 'NVDA', market: 'US' }).identityKey]: 9.0
        }
      }
    })

    expect(res.multiLensSynthesis?.reportId).toBe(res.report.id)
    expect(res.multiLensSynthesis?.riskOverride.severity).toBe('veto')

    const sigA = res.report.payload.signals.find((s) => s.symbol === 'AAPL')!
    const sigB = res.report.payload.signals.find((s) => s.symbol === 'NVDA')!
    expect(sigA.finalAction).toBe('watch')
    expect(sigA.guardrailApplied).toBe(false)
    expect(sigB.finalAction).toBe('watch')
    expect(sigB.guardrailApplied).toBe(true)
    expect(sigB.guardrailReason).toMatch(/reserve redline/i)
  })

  it('downgrades concentrated Symbol A (40%) without altering unrelated Symbol B (5%) in persisted payload', async () => {
    const artifact = makeRawArtifact([
      makeRawSignal({ symbol: 'AAPL', market: 'US', rawScore: 84, rawAction: 'buy', confidence: 'high' }),
      makeRawSignal({ symbol: 'NVDA', market: 'US', rawScore: 76, rawAction: 'buy', confidence: 'high' })
    ])
    const { impl } = makeSpawn(() => ({
      code: 0,
      stdout: JSON.stringify({ type: 'result', is_error: false, structured_output: artifact })
    }))

    const svc = createLocalAgentService(makeDeps({ spawnImpl: impl }))
    const res = await svc.runLocalAnalysis({
      provider: 'claude',
      riskContext: {
        reserveStatus: 'sufficient',
        positionWeightPctByKey: {
          [normalizeInstrumentIdentity({ symbol: 'AAPL', market: 'US' }).identityKey]: 40.0,
          [normalizeInstrumentIdentity({ symbol: 'NVDA', market: 'US' }).identityKey]: 5.0
        }
      }
    })

    expect(res.multiLensSynthesis?.reportId).toBe(res.report.id)
    expect(res.multiLensSynthesis?.riskOverride.severity).toBe('downgrade')

    const sigA = res.report.payload.signals.find((s) => s.symbol === 'AAPL')!
    const sigB = res.report.payload.signals.find((s) => s.symbol === 'NVDA')!

    expect(sigA.finalAction).toBe('watch')
    expect(sigA.guardrailApplied).toBe(true)
    expect(sigA.guardrailReason).toMatch(/40\.0%/)

    expect(sigB.finalAction).toBe('buy')
    expect(sigB.guardrailApplied).toBe(false)
    expect(sigB.guardrailReason).toBeNull()
  })

  it('blocks Buy on reserveStatus=unknown and binds reportId on both runLocalAnalysis and importManualResult', async () => {
    const artifact = makeRawArtifact([
      makeRawSignal({ symbol: 'MSFT', market: 'US', rawScore: 86, rawAction: 'strong_buy', confidence: 'high' })
    ])
    const { impl } = makeSpawn(() => ({
      code: 0,
      stdout: JSON.stringify({ type: 'result', is_error: false, structured_output: artifact })
    }))

    const svc = createLocalAgentService(makeDeps({ spawnImpl: impl }))

    const cliRes = await svc.runLocalAnalysis({
      provider: 'claude',
      privacyRatioOnly: true,
      riskContext: { reserveStatus: 'unknown' }
    })
    expect(cliRes.multiLensSynthesis?.reportId).toBe(cliRes.report.id)
    expect(cliRes.multiLensSynthesis?.riskLens.reserveSafe).toBe(false)
    expect(cliRes.multiLensSynthesis?.riskLens.reserveStatus).toBe('unknown')
    expect(cliRes.report.payload.signals[0].finalAction).toBe('watch')
    expect(cliRes.report.payload.signals[0].guardrailApplied).toBe(true)

    const manualRes = svc.importManualResult({
      rawText: JSON.stringify(artifact),
      strategyLens: 'quality_growth',
      riskContext: { reserveStatus: 'unknown' }
    })
    expect(manualRes.multiLensSynthesis?.reportId).toBe(manualRes.report.id)
    expect(manualRes.multiLensSynthesis?.riskLens.reserveSafe).toBe(false)
    expect(manualRes.multiLensSynthesis?.riskLens.reserveStatus).toBe('unknown')
    expect(manualRes.report.payload.signals[0].finalAction).toBe('watch')

    // Guidance suffix also surfaces unknown reserve warning cleanly in both locales
    const enGuidance = buildStructuredAnalysisGuidanceSuffix({
      riskContext: { reserveStatus: 'unknown' },
      privacyMode: 'privacy_ratio_only',
      locale: 'en'
    })
    expect(enGuidance).toMatch(/unknown\/unverified/i)
    const zhGuidance = buildStructuredAnalysisGuidanceSuffix({
      riskContext: { reserveStatus: 'unknown' },
      privacyMode: 'privacy_ratio_only',
      locale: 'zh-CN'
    })
    expect(zhGuidance).toContain('未知/无法核验')
  })
})

// ---------------------------------------------------------------------------
// 5. IPC End-to-End Verification (`registerIpc.ts` 3-State Reserve + Per-Symbol Weights)
// ---------------------------------------------------------------------------

describe('v1.7.1 registerIpcHandlers end-to-end risk context assembly', () => {
  const tempDirs: string[] = []
  const runtimes: RegisteredIpcRuntime[] = []
  const managers: ProfileManager[] = []
  const cacheDbs: MarketCacheDb[] = []

  afterEach(() => {
    while (runtimes.length > 0) {
      try {
        runtimes.pop()!.dispose()
      } catch {
        // ignore
      }
    }
    while (cacheDbs.length > 0) {
      try {
        cacheDbs.pop()!.close()
      } catch {
        // ignore
      }
    }
    while (managers.length > 0) {
      try {
        managers.pop()!.close()
      } catch {
        // ignore
      }
    }
    while (tempDirs.length > 0) {
      try {
        fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
      } catch {
        // ignore
      }
    }
    vi.restoreAllMocks()
  })

  function createIpcHarness(artifactProvider: () => Record<string, unknown>) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-v171-ipc-'))
    tempDirs.push(tmpDir)
    const storagePaths = resolveStoragePaths(tmpDir)
    ensureStorageDirectories(storagePaths)

    const lockStore = new DeviceLockStore(resolveLockConfigPath(storagePaths.userDataDir))
    const trustedFrame = { url: 'http://localhost:5173/index.html', processId: 1, routingId: 1 }
    const trustedEvent: IpcEventLike = { senderFrame: trustedFrame }

    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => trustedFrame,
      isPackaged: false,
      devOrigin: 'http://localhost:5173'
    })

    const writeGateBridge = createGuardWriteGateBridge(guard)
    const profileManager = new ProfileManager(storagePaths, writeGateBridge)
    managers.push(profileManager)

    const openRes = profileManager.openProfile('real', { demoAnchorDate: '2026-12-14' })
    guard.setDbHealth(openRes.health.state)
    const repos = createRepositories(openRes.engine!, {
      writeGate: writeGateBridge,
      nowProvider: () => FIXED_NOW,
      getLedgerGeneration: () => guard.getLedgerGeneration()
    })

    const quoteSessionMock: ElectronSessionLike = {
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined),
      fetch: vi.fn(async () => new Response('{}', { status: 404 }))
    }
    const quoteSessionClient = new QuoteSessionClient({
      session: quoteSessionMock,
      initialProxyConfig: { mode: 'direct', protocol: 'http', host: '', port: 0 }
    })
    const quoteService = new QuoteService({
      sessionClient: quoteSessionClient,
      nowProvider: () => FIXED_NOW.getTime()
    })
    const marketCacheDb = new MarketCacheDb(
      path.join(storagePaths.userDataDir, 'cache', 'market-cache.db'),
      { nowProvider: () => FIXED_NOW }
    )
    cacheDbs.push(marketCacheDb)

    const ohlcvService = new OhlcvService({
      cacheDb: marketCacheDb,
      sessionClient: quoteSessionClient,
      nowProvider: () => FIXED_NOW
    })
    const fundamentalsMacroService = new FundamentalsMacroService({
      sessionClient: quoteSessionClient,
      nowProvider: () => FIXED_NOW
    })

    const trustedBinDir = path.join(tmpDir, 'trusted-bin')
    fs.mkdirSync(trustedBinDir, { recursive: true })
    fs.writeFileSync(path.join(trustedBinDir, 'claude.exe'), 'stub', 'utf8')

    const { impl: spawnImpl } = makeSpawn(() => ({
      code: 0,
      stdout: JSON.stringify({
        type: 'result',
        is_error: false,
        structured_output: artifactProvider()
      })
    }))

    const localAgentService = createLocalAgentService({
      securityDir: storagePaths.securityDir,
      tempRootDir: path.join(tmpDir, 'agent-tmp'),
      platform: 'win32',
      env: { PATH: trustedBinDir, SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' },
      fileExists: (p) => fs.existsSync(p),
      spawnImpl,
      now: () => FIXED_NOW,
      captureRunContext: (runId) => ({
        runId,
        expectedProfile: profileManager.getActiveProfile(),
        startSessionEpoch: guard.getEpoch(),
        startLedgerGen: guard.getLedgerGeneration()
      }),
      buildPrompt: async (args) => {
        const { result: built, scopeBinding } = buildAgentContextPackWithScopeMeta(
          { ...repos, ohlcvService },
          {
            scope: args.scope,
            groupScopeKey: args.groupScopeKey,
            asOfDate: args.asOfDate,
            strategyLens: args.strategyLens,
            includeAmounts: args.includeAmounts,
            privacyRatioOnly: args.privacyRatioOnly,
            targetMode: args.targetMode,
            focusSymbols: args.focusSymbols,
            target: args.target
          },
          { now: () => FIXED_NOW }
        )
        return {
          combinedPrompt: built.combinedPrompt,
          promptHash: built.promptHash,
          privacyMode: built.pack.privacyMode,
          asOfDate: built.pack.asOfDate,
          scope: built.pack.scope,
          groupScopeKey: built.pack.groupScopeKey,
          contextPackSummary: summarizeContextPack(built),
          scopeBinding
        }
      },
      persistResult: (args) =>
        repos.portfolio.agentResearch.saveAnalysisResult({
          ...args,
          scopeBinding: args.scopeBinding ?? null
        })
    })

    const handlers = new Map<string, (event: IpcEventLike, ...args: unknown[]) => Promise<unknown>>()
    const ipcMain: IpcMainRegistrarLike = {
      handle: (channel, listener) => handlers.set(channel, listener),
      removeHandler: (channel) => handlers.delete(channel)
    }
    const sender: WebContentsSenderLike = {
      isDestroyed: () => false,
      send: vi.fn()
    }
    const dialogs: DesktopDialogsLike = {
      showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
      showSaveDialog: vi.fn(async () => ({ canceled: true }))
    }

    const runtime = registerIpcHandlers({
      ipcMain,
      appVersion: '1.7.1-test',
      guard,
      profileManager,
      writeGateBridge,
      storagePaths,
      quoteSessionClient,
      quoteService,
      marketCacheDb,
      ohlcvService,
      fundamentalsMacroService,
      localAgentService,
      notifier: new PrivacyNotifier({
        getActiveProfile: () => profileManager.getActiveProfile(),
        notificationFactory: {
          isSupported: () => false,
          create: () => ({ show: () => undefined, on: () => undefined })
        }
      }),
      broadcaster: createWindowEventBroadcaster(() => sender),
      dialogs,
      openPathInOsExplorer: async () => '',
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(() => false),
        close: vi.fn(),
        isMaximized: vi.fn(() => false)
      },
      nowProvider: () => FIXED_NOW
    })
    runtimes.push(runtime)
    const ipcRepos = runtime.getRepositories()!

    const ipcRenderer: IpcRendererLike = {
      invoke: async (channel: string, ...args: unknown[]) => {
        const handler = handlers.get(channel)
        if (!handler) throw new Error(`No IPC handler registered for ${channel}`)
        return handler(trustedEvent, ...args)
      },
      on: vi.fn(),
      removeListener: vi.fn()
    }
    const folioApi = createFolioApi(ipcRenderer)

    return { repos: ipcRepos, folioApi }
  }

  it('passes reserveStatus=unknown (NOT reserveSafe=true) when cashMetrics throws or has missing obligation FX', async () => {
    const artifact = makeRawArtifact([
      makeRawSignal({ symbol: '600519', market: 'CN_A', rawScore: 86, rawAction: 'strong_buy', confidence: 'high' })
    ])
    const { repos, folioApi } = createIpcHarness(() => artifact)

    // Case 1: Cash metrics throws an unexpected error -> MUST fail closed as 'unknown' and block strong_buy
    const spy = vi.spyOn(repos.obligations, 'getCashMetrics').mockImplementationOnce(() => {
      throw new Error('simulated cash metrics failure')
    })

    const errRes = await folioApi.runLocalAgentAnalysis({
      provider: 'claude',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      targetMode: 'portfolio',
      privacyRatioOnly: true
    })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(errRes.ok).toBe(true)
    if (!errRes.ok) throw new Error(errRes.message)
    expect(errRes.data.multiLensSynthesis?.riskLens.reserveSafe).toBe(false)
    expect(errRes.data.multiLensSynthesis?.riskLens.reserveStatus).toBe('unknown')
    expect(errRes.data.multiLensSynthesis?.reportId).toBe(errRes.data.report.id)
    expect(errRes.data.signals[0].finalAction).toBe('watch')
    expect(errRes.data.signals[0].guardrailApplied).toBe(true)

    // Case 2: Foreign-currency obligation with missing USD/CNY FX -> obligationFxComplete=false -> 'unknown' -> blocks Buy
    const groups = repos.portfolio.listGroups()
    const invGroup = groups.find((g) => g.scope === 'investment') ?? groups[0]
    const usdCash = repos.portfolio.upsertAccount({
      name: 'USD Cash Account',
      institution: 'Demo Bank',
      accountType: 'bank',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    const usdCardAcc = repos.portfolio.upsertAccount({
      name: 'USD Credit Card',
      institution: 'Demo Bank',
      accountType: 'credit_card',
      defaultCurrency: 'USD',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: invGroup.id
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-14',
      accountId: usdCash.id,
      grossAmountMinor: toMinorUnits(10_000, 'USD'),
      currency: 'USD',
      txFxRateMicros: 7_200_000,
      linkCashAccount: false
    })
    const card = repos.obligations.upsertCard({
      accountId: usdCardAcc.id,
      cardName: 'USD Visa',
      issuer: 'Demo Bank',
      last4: '9999',
      creditLimitMinor: toMinorUnits(20_000, 'USD'),
      currency: 'USD',
      statementDay: 1,
      dueDayType: 'fixed_day',
      dueDayValue: 24,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: usdCash.id,
      repayMode: 'manual',
      remindDays: [3],
      remindTimeHhmm: '09:00',
      active: true
    })
    repos.obligations.upsertStatement({
      cardId: card.id,
      cycleKey: '2026-12',
      statementDate: '2026-12-01',
      dueDate: '2026-12-24',
      currency: 'USD',
      linkedCashAccountIdSnapshot: usdCash.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(500, 'USD'),
      adjustmentsMinor: 0,
      unbilledAmountMinor: 0
    })

    const missingFxRes = await folioApi.runLocalAgentAnalysis({
      provider: 'claude',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      targetMode: 'portfolio',
      privacyRatioOnly: true
    })
    expect(missingFxRes.ok).toBe(true)
    if (!missingFxRes.ok) throw new Error(missingFxRes.message)
    expect(missingFxRes.data.multiLensSynthesis?.riskLens.reserveSafe).toBe(false)
    expect(missingFxRes.data.multiLensSynthesis?.riskLens.reserveStatus).toBe('unknown')
    expect(missingFxRes.data.signals[0].finalAction).toBe('watch')
  })

  it('builds per-symbol positionWeightPctByKey in registerIpc so 80% holding downgrades only itself and leaves 20% holding Buy intact', async () => {
    const artifact = makeRawArtifact([
      makeRawSignal({ symbol: '600519', name: 'Kweichow Moutai', market: 'CN_A', rawScore: 82, rawAction: 'buy', confidence: 'high' }),
      makeRawSignal({ symbol: '000858', name: 'Wuliangye', market: 'CN_A', rawScore: 76, rawAction: 'buy', confidence: 'high' })
    ])
    const { repos, folioApi } = createIpcHarness(() => artifact)

    const groups = repos.portfolio.listGroups()
    const invGroup = groups.find((g) => g.scope === 'investment') ?? groups[0]
    const cnAcc = repos.portfolio.upsertAccount({
      name: 'CN Broker Account',
      institution: 'Demo Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-11-01',
      accountId: cnAcc.id,
      grossAmountMinor: toMinorUnits(200_000, 'CNY'),
      currency: 'CNY',
      linkCashAccount: false
    })

    const moutai = repos.portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: 'Kweichow Moutai',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: 100 * QTY_SCALE,
      allowFractional: false,
      minTradeMinor: 0,
      defaultFeeBps: 5,
      includeInInvestment: true,
      accountId: cnAcc.id,
      groupId: invGroup.id
    })
    const wuliangye = repos.portfolio.upsertAsset({
      symbol: '000858',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: 'Wuliangye',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: 100 * QTY_SCALE,
      allowFractional: false,
      minTradeMinor: 0,
      defaultFeeBps: 5,
      includeInInvestment: true,
      accountId: cnAcc.id,
      groupId: invGroup.id
    })

    // 80,000 CNY in 600519 (80% of invested holdings) + 20,000 CNY in 000858 (20% of invested holdings)
    repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-11-05',
      accountId: cnAcc.id,
      assetId: moutai.id,
      cashAccountId: cnAcc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(800),
      grossAmountMinor: toMinorUnits(80_000, 'CNY'),
      currency: 'CNY'
    })
    repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-11-06',
      accountId: cnAcc.id,
      assetId: wuliangye.id,
      cashAccountId: cnAcc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(200),
      unitPriceScaled: toScaledPrice(100),
      grossAmountMinor: toMinorUnits(20_000, 'CNY'),
      currency: 'CNY'
    })
    // Seed fresh quotes so portfolio dataHealthGrade is 'healthy' (isolating concentration test cleanly)
    repos.portfolio.setManualQuoteOverride(moutai.id, toScaledPrice(800))
    repos.portfolio.setManualQuoteOverride(wuliangye.id, toScaledPrice(100))

    const res = await folioApi.runLocalAgentAnalysis({
      provider: 'claude',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      targetMode: 'watchlist_batch',
      focusSymbols: ['600519', '000858'],
      privacyRatioOnly: true
    })

    expect(res.ok).toBe(true)
    if (!res.ok) throw new Error(res.message)

    const synth = res.data.multiLensSynthesis!
    expect(synth).toBeDefined()
    expect(synth.reportId).toBe(res.data.report.id)
    expect(synth.riskLens.reserveSafe).toBe(true)
    expect(synth.riskLens.reserveStatus).toBe('sufficient')
    expect(synth.riskOverride.severity).toBe('downgrade')
    expect(synth.perSymbolArbitration).toHaveLength(2)

    const arb600519 = synth.perSymbolArbitration!.find((e) => e.symbol === '600519')!
    const arb000858 = synth.perSymbolArbitration!.find((e) => e.symbol === '000858')!

    expect(arb600519.positionWeightPct).toBeCloseTo(80, 0)
    expect(arb600519.overrideTriggered).toBe(true)
    expect(arb600519.severity).toBe('downgrade')
    expect(arb600519.canonicalFinalAction).toBe('watch')

    expect(arb000858.positionWeightPct).toBeCloseTo(20, 0)
    expect(arb000858.overrideTriggered).toBe(false)
    expect(arb000858.severity).toBe('none')
    expect(arb000858.canonicalFinalAction).toBe('buy')

    const persisted600519 = res.data.signals.find((s) => s.symbol === '600519')!
    const persisted000858 = res.data.signals.find((s) => s.symbol === '000858')!
    expect(persisted600519.finalAction).toBe('watch')
    expect(persisted600519.guardrailApplied).toBe(true)
    expect(persisted000858.finalAction).toBe('buy')
    expect(persisted000858.guardrailApplied).toBe(false)
  })
})
