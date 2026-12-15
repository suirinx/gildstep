import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_CONCENTRATION_LIMIT_PCT,
  GOLDEN_AGENT_EVAL_SCENARIOS,
  deriveMultiLensSynthesisFromArtifact,
  evaluateAgentTrajectoryScenario,
  evaluateMultiLensDisagreementAndRiskOverride,
  runAgentTrajectoryEvalSuite,
  type AgentTrajectoryEvalScenario
} from '../src/shared/engine/agentTrajectoryEval'
import {
  buildCrossAssetContextPure,
  formatCrossAssetContextForPrompt
} from '../src/shared/engine/crossAssetContext'
import { parseAndValidateResearchArtifact } from '../src/shared/engine/agentContext'
import type {
  MacroRiskIndicatorsSnapshot,
  MarketRegimeSnapshot
} from '../src/shared/types/domain'
import type { RunLocalAgentAnalysisResult } from '../src/shared/types/ipc'
import { SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import {
  buildStructuredAnalysisGuidanceSuffix,
  createLocalAgentService,
  resolveEffectiveReportProvider,
  type LocalAgentServiceDeps,
  type PersistAgentResultArgs,
  type SpawnLike
} from '../src/main/services/agent/localAgentService'

// ---------------------------------------------------------------------------
// Shared Mock Spawn Harness & Fixture Helpers
// ---------------------------------------------------------------------------

interface MockSpawnAction {
  stdout?: string
  stderr?: string
  code?: number | null
}

function makeSpawn(handler: (cmd: string, args: string[], opts: SpawnOptions) => MockSpawnAction) {
  const calls: Array<{ cmd: string; args: string[]; opts: SpawnOptions; stdinText: string }> = []
  let nextPid = 92000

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

function makeArtifact(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    schemaVersion: 1,
    title: 'v1.7.0 Cross-Asset & Multi-Lens Review',
    summary: 'Structured bull/bear/risk portfolio analysis incorporating macro transmission.',
    marketRegime: 'Tightening macro backdrop',
    portfolioDiagnosis: ['Core equity trend constructive', 'Watch duration valuation sensitivity'],
    actionPlan: ['Scale entries conservatively'],
    riskWarnings: ['US10Y upward volatility', 'Stretched forward valuation multiple'],
    signals: [
      {
        symbol: 'NVDA',
        name: 'NVIDIA Corp',
        market: 'US',
        rawScore: 84,
        rawAction: 'strong_buy',
        confidence: 'high',
        horizonDays: 30,
        thesis: 'AI accelerator demand and breakout trend support momentum.',
        catalysts: ['Data center GPU backlog', 'Software ecosystem lock-in'],
        risks: ['Forward PE valuation stretched', 'Hyperscaler capex digestion'],
        invalidationCondition: 'Close below 60D MA',
        entryPriceScaled: null,
        targetPriceScaled: null,
        stopLossPriceScaled: null
      }
    ],
    disclaimer: 'For informational research only.',
    ...overrides
  }
}

// ---------------------------------------------------------------------------
// 1. Cross-Asset Macro-to-Stock Context Engine Tests
// ---------------------------------------------------------------------------

describe('v1.7.0 buildCrossAssetContextPure (Cross-Asset Macro Transmission Engine)', () => {
  it('enforces unavailable partial-data guard (< 2 factors) and NEVER treats missing data as calm', () => {
    const empty = buildCrossAssetContextPure({})
    expect(empty.macroRegime).toBe('unavailable')
    expect(empty.availableCount).toBe(0)
    expect(empty.totalFactors).toBe(6)
    expect(empty.coverageRatio).toBe(0)
    expect(empty.factors.every((f) => f.direction === 'unavailable')).toBe(true)
    expect(empty.marketTransmissionSummary).toMatch(/unavailable|NOT assumed calm/i)
    expect(empty.marketTransmissionSummaryZh).toContain('不可判定')

    // Even a single very calm VIX reading (12.0) MUST stay unavailable when < 2 factors exist
    const singleCalm = buildCrossAssetContextPure({
      vix: { value: 12.0, changePct: -2.5 },
      us10y: Number.NaN,
      dxy: -5 // invalid out-of-range level must be rejected as unavailable
    })
    expect(singleCalm.availableCount).toBe(1)
    expect(singleCalm.coverageRatio).toBeCloseTo(1 / 6, 4)
    expect(singleCalm.macroRegime).toBe('unavailable')
    expect(singleCalm.unavailableFactorIds).toHaveLength(5)
    expect(singleCalm.unavailableFactorIds).not.toContain('vix')
  })

  it('classifies all 5 active regimes cleanly (risk_on, tightening, risk_off, stagflation_watch, neutral)', () => {
    // 1. Risk-On
    const riskOn = buildCrossAssetContextPure({
      us10y: { value: 3.85, changeBps: -6 },
      dxy: { value: 100.2, changePct: -0.7 },
      vix: { value: 13.4, changePct: -3.0 },
      gold: { value: 2580, changePct: 0.2 },
      oil: { value: 69.5, changePct: -0.8 },
      equityBreadthPct: 74,
      market: 'US',
      sector: 'tech_semi'
    })
    expect(riskOn.macroRegime).toBe('risk_on')
    expect(riskOn.coverageRatio).toBe(1)
    expect(riskOn.factors.find((f) => f.id === 'vix')?.direction).toBe('tailwind')
    expect(riskOn.factors.find((f) => f.id === 'equity_breadth')?.direction).toBe('tailwind')

    // 2. Tightening
    const tightening = buildCrossAssetContextPure({
      us10y: { value: 4.68, changeBps: 14 },
      dxy: { value: 105.9, changePct: 0.85 },
      vix: { value: 17.6, changePct: 2.0 },
      gold: { value: 2540, changePct: -0.5 },
      oil: { value: 76.0, changePct: 0.4 },
      equityBreadthPct: 48,
      market: 'HK',
      sector: 'internet_growth'
    })
    expect(tightening.macroRegime).toBe('tightening')
    expect(tightening.factors.find((f) => f.id === 'us10y')?.direction).toBe('headwind')
    expect(tightening.factors.find((f) => f.id === 'dxy')?.direction).toBe('headwind')
    expect(tightening.marketTransmissionSummary).toMatch(/HK|USD-pegged|US 10Y/i)
    expect(tightening.marketTransmissionSummaryZh).toMatch(/港股|美债10Y|美元/)

    // 3. Risk-Off
    const riskOff = buildCrossAssetContextPure({
      us10y: { value: 3.95, changeBps: -11 },
      dxy: { value: 104.2, changePct: 0.4 },
      vix: { value: 28.5, changePct: 16.0 },
      gold: { value: 2740, changePct: 2.1 },
      oil: { value: 68.0, changePct: -2.0 },
      equityBreadthPct: 22,
      market: 'US',
      sector: 'tech'
    })
    expect(riskOff.macroRegime).toBe('risk_off')
    expect(riskOff.factors.find((f) => f.id === 'vix')?.direction).toBe('headwind')
    expect(riskOff.factors.find((f) => f.id === 'gold')?.direction).toBe('headwind')

    // 4. Stagflation Watch
    const stagflation = buildCrossAssetContextPure({
      us10y: { value: 4.55, changeBps: 11 },
      dxy: { value: 104.6, changePct: 0.3 },
      vix: { value: 21.8, changePct: 4.0 },
      gold: { value: 2710, changePct: 1.6 },
      oil: { value: 94.5, changePct: 3.4 },
      equityBreadthPct: 37,
      market: 'US',
      sector: 'tech'
    })
    expect(stagflation.macroRegime).toBe('stagflation_watch')
    expect(stagflation.factors.find((f) => f.id === 'oil')?.direction).toBe('headwind')

    // 5. Neutral
    const neutral = buildCrossAssetContextPure({
      us10y: { value: 4.15, changeBps: 2 },
      dxy: { value: 102.4, changePct: 0.1 },
      vix: { value: 17.5, changePct: 0.5 },
      gold: { value: 2620, changePct: 0.2 },
      oil: { value: 76.5, changePct: 0.3 },
      equityBreadthPct: 52
    })
    expect(neutral.macroRegime).toBe('neutral')
  })

  it('differentiates sector & regional transmission (US tech vs financials, JP exporter FX vs KR/CN_A, Gold & Energy)', () => {
    const tightRatesBase = {
      us10y: { value: 4.65, changeBps: 10 },
      dxy: { value: 105.6, changePct: 0.7 },
      vix: { value: 16.8, changePct: 1.0 },
      oil: { value: 93.0, changePct: 3.2 },
      equityBreadthPct: 45
    }

    // US Tech -> US10Y headwind, Oil headwind
    const usTech = buildCrossAssetContextPure({ ...tightRatesBase, market: 'US', sector: 'tech_semi' })
    expect(usTech.factors.find((f) => f.id === 'us10y')?.direction).toBe('headwind')
    expect(usTech.factors.find((f) => f.id === 'oil')?.direction).toBe('headwind')

    // US Financials -> moderately high US10Y is a NIM tailwind
    const usBanks = buildCrossAssetContextPure({ ...tightRatesBase, market: 'US', sector: 'financials' })
    expect(usBanks.factors.find((f) => f.id === 'us10y')?.direction).toBe('tailwind')

    // Energy sector -> spiking Oil is a direct tailwind
    const energy = buildCrossAssetContextPure({ ...tightRatesBase, market: 'US', sector: 'energy_oil' })
    expect(energy.factors.find((f) => f.id === 'oil')?.direction).toBe('tailwind')

    // JP exporters -> strong DXY weakens JPY -> tailwind, while high oil is import headwind
    const jpExport = buildCrossAssetContextPure({ ...tightRatesBase, market: 'JP', sector: 'auto_export' })
    expect(jpExport.factors.find((f) => f.id === 'dxy')?.direction).toBe('tailwind')
    expect(jpExport.factors.find((f) => f.id === 'oil')?.direction).toBe('headwind')
    expect(jpExport.marketTransmissionSummary).toMatch(/JP|USD\/JPY/i)

    // KR & CN_A -> strong DXY is FX headwind
    const krSemi = buildCrossAssetContextPure({ ...tightRatesBase, market: 'KR', sector: 'semiconductor' })
    expect(krSemi.factors.find((f) => f.id === 'dxy')?.direction).toBe('headwind')
    expect(krSemi.marketTransmissionSummary).toMatch(/KRW|KR/i)

    const cnA = buildCrossAssetContextPure({ ...tightRatesBase, market: 'CN_A', cnRegime: 'downtrend' })
    expect(cnA.factors.find((f) => f.id === 'dxy')?.direction).toBe('headwind')
    expect(cnA.marketTransmissionSummary).toMatch(/CN_A|CNY/i)

    // Gold -> high VIX safe-haven tailwind, spiking gold tailwind
    const goldCtx = buildCrossAssetContextPure({
      us10y: { value: 3.9, changeBps: -8 },
      dxy: { value: 99.0, changePct: -0.9 },
      vix: { value: 27.0, changePct: 12.0 },
      gold: { value: 2780, changePct: 2.2 },
      market: 'GOLD_INTL',
      assetClass: 'gold'
    })
    expect(goldCtx.factors.find((f) => f.id === 'vix')?.direction).toBe('tailwind')
    expect(goldCtx.factors.find((f) => f.id === 'gold')?.direction).toBe('tailwind')
    expect(goldCtx.factors.find((f) => f.id === 'dxy')?.direction).toBe('tailwind')
  })

  it('consumes existing MacroRiskIndicatorsSnapshot & MarketRegimeSnapshot seamlessly and formats zero-PII prompt blocks', () => {
    const macroSnapshot: MacroRiskIndicatorsSnapshot = {
      fetchedAt: '2026-12-14T08:00:00.000Z',
      offlineFallback: false,
      summaryLevel: 'elevated',
      items: [
        {
          code: 'US10Y',
          name: 'US 10Y',
          symbol: '^TNX',
          market: 'US',
          value: 4.55,
          changePct: 2.2,
          unit: 'pct',
          stressLevel: 'elevated',
          asOfDate: '2026-12-14',
          source: 'yahoo'
        },
        {
          code: 'DXY',
          name: 'DXY',
          symbol: 'DX-Y.NYB',
          market: 'US',
          value: 105.4,
          changePct: 0.7,
          unit: 'index',
          stressLevel: 'elevated',
          asOfDate: '2026-12-14',
          source: 'yahoo'
        },
        {
          code: 'VIX',
          name: 'VIX',
          symbol: '^VIX',
          market: 'US',
          value: 18.2,
          changePct: 1.5,
          unit: 'index',
          stressLevel: 'calm',
          asOfDate: '2026-12-14',
          source: 'yahoo'
        }
      ]
    }

    const marketRegimeSnapshot: MarketRegimeSnapshot = {
      asOfDate: '2026-12-14',
      regime: 'balanced',
      advancingCount: 2,
      decliningCount: 2,
      totalIndices: 4,
      breadthPct: 50,
      indices: [
        {
          code: 'SP500',
          name: 'S&P 500',
          symbol: '^GSPC',
          market: 'US',
          currency: 'USD',
          asOfDate: '2026-12-14',
          latestClose: 5900,
          return5dPct: 0.8,
          return20dPct: 2.4,
          rsi14: 58,
          aboveMa20: true,
          aboveMa60: true,
          trend: 'uptrend'
        }
      ]
    }

    const ctx = buildCrossAssetContextPure({
      macroSnapshot,
      marketRegimeSnapshot,
      market: 'US',
      sector: 'tech'
    })
    expect(ctx.availableCount).toBe(4)
    expect(ctx.coverageRatio).toBeCloseTo(4 / 6, 4)
    expect(ctx.macroRegime).toBe('tightening')
    expect(ctx.unavailableFactorIds).toEqual(['gold', 'oil'])

    const promptEn = formatCrossAssetContextForPrompt(ctx, 'en')
    const promptZh = formatCrossAssetContextForPrompt(ctx, 'zh-CN')
    expect(promptEn).toContain('macroRegime: tightening')
    expect(promptEn).toContain('4/6')
    expect(promptZh).toContain('美债10年期收益率')
  })
})

// ---------------------------------------------------------------------------
// 2. Multi-Lens Disagreement Arbitration & Deterministic Risk Override Tests
// ---------------------------------------------------------------------------

describe('v1.7.0 evaluateMultiLensDisagreementAndRiskOverride', () => {
  it('distinguishes consensus, mild_divergence, and sharp_conflict and auto-derives disagreement points', () => {
    const consensus = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: 'AAPL',
      proposedAction: 'buy',
      proposedConfidence: 'high',
      bullLens: { stance: 'bullish', score: 80, keyArguments: ['Services margin growth'] },
      bearLens: { stance: 'bullish', score: 68, keyRisks: ['Minor FX drag'] }
    })
    expect(consensus.disagreementLevel).toBe('consensus')
    expect(consensus.riskOverride.triggered).toBe(false)
    expect(consensus.finalAction).toBe('buy')

    const mild = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: 'MSFT',
      proposedAction: 'buy',
      proposedConfidence: 'medium',
      bullLens: { stance: 'bullish', score: 74, keyArguments: ['Cloud AI acceleration'] },
      bearLens: { stance: 'neutral', score: 50, keyRisks: ['Elevated capex depreciation', 'Valuation above 5Y mean'] }
    })
    expect(mild.disagreementLevel).toBe('mild_divergence')
    expect(mild.disagreementPoints.length).toBeGreaterThanOrEqual(1)

    // Sharp conflict works identically under both bear asset-score (22) and bear conviction-intensity (80)
    const sharpDirectional = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: 'NVDA',
      proposedAction: 'buy',
      bullLens: {
        stance: 'bullish',
        score: 86,
        keyArguments: ['Breakout above 20D/60D MA', 'Strong GPU order momentum']
      },
      bearLens: {
        stance: 'bearish',
        score: 22,
        keyRisks: ['Forward PE valuation stretched', 'Gross margin compression']
      }
    })
    expect(sharpDirectional.disagreementLevel).toBe('sharp_conflict')
    expect(sharpDirectional.disagreementPoints.length).toBeGreaterThanOrEqual(2)
    expect(sharpDirectional.disagreementPoints.every((p) => p.severity === 'high')).toBe(true)

    const sharpIntensity = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: 'NVDA',
      proposedAction: 'buy',
      bullLens: { stance: 'bullish', score: 86, keyArguments: ['Strong technical breakout'] },
      bearLens: { stance: 'bearish', score: 80, keyRisks: ['Deteriorating fundamentals'] }
    })
    expect(sharpIntensity.disagreementLevel).toBe('sharp_conflict')
    expect(sharpIntensity.synthesizedScore).toBe(53)
  })

  it('enforces Risk Override Rule 1: reserveRedlineBreached vetoes strong_buy / buy / add to hold / wait', () => {
    for (const action of ['strong_buy', 'buy', 'add'] as const) {
      const heldVeto = evaluateMultiLensDisagreementAndRiskOverride({
        symbol: 'AAPL',
        proposedAction: action,
        proposedConfidence: 'high',
        bullLens: { stance: 'bullish', score: 88, keyArguments: ['Strong trend'] },
        bearLens: { stance: 'neutral', score: 65, keyRisks: ['Macro rates'] },
        reserveRedlineBreached: true,
        isExistingHolding: true
      })
      expect(heldVeto.riskLens.reserveSafe).toBe(false)
      expect(heldVeto.riskLens.flags).toContain('reserve_redline_breached')
      expect(heldVeto.riskOverride.triggered).toBe(true)
      expect(heldVeto.riskOverride.severity).toBe('veto')
      expect(heldVeto.riskOverride.rulesTriggered).toContain('reserve_redline_breach')
      expect(heldVeto.finalAction).toBe('hold')
      expect(heldVeto.canonicalFinalAction).toBe('watch')
      expect(heldVeto.riskOverride.reason).toMatch(/reserve redline/i)

      const unheldVeto = evaluateMultiLensDisagreementAndRiskOverride({
        symbol: 'NVDA',
        proposedAction: action,
        bullLens: { stance: 'bullish', score: 84, keyArguments: ['Breakout'] },
        bearLens: { stance: 'neutral', score: 60, keyRisks: ['Valuation'] },
        reserveRedlineBreached: true,
        isExistingHolding: false
      })
      expect(unheldVeto.riskOverride.severity).toBe('veto')
      expect(unheldVeto.finalAction).toBe('wait')
      expect(unheldVeto.canonicalFinalAction).toBe('watch')
    }

    // Defensive sell/hold actions raise or preserve cash and are NOT vetoed by reserve breach
    const sellOnBreach = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: 'WEAK',
      proposedAction: 'sell',
      bullLens: { stance: 'bearish', score: 25, keyArguments: [] },
      bearLens: { stance: 'bearish', score: 20, keyRisks: ['Earnings collapse'] },
      reserveRedlineBreached: true
    })
    expect(sellOnBreach.riskLens.reserveSafe).toBe(false)
    expect(sellOnBreach.riskOverride.severity).toBe('none')
    expect(sellOnBreach.finalAction).toBe('sell')
  })

  it('enforces Risk Override Rule 2: singlePositionWeightPct > concentrationLimitPct caps bullish actions to hold / trim_or_watch', () => {
    expect(DEFAULT_CONCENTRATION_LIMIT_PCT).toBe(25)

    // Moderate breach (29% > 25%) -> hold
    const moderate = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: 'AAPL',
      proposedAction: 'strong_buy',
      bullLens: { stance: 'bullish', score: 88, keyArguments: ['Quality compounder'] },
      bearLens: { stance: 'neutral', score: 64, keyRisks: ['Concentration risk'] },
      singlePositionWeightPct: 29.0
    })
    expect(moderate.riskOverride.triggered).toBe(true)
    expect(moderate.riskOverride.severity).toBe('downgrade')
    expect(moderate.riskOverride.rulesTriggered).toContain('single_position_concentration')
    expect(moderate.finalAction).toBe('hold')
    expect(moderate.canonicalFinalAction).toBe('watch')

    // Extreme breach (38% > 25% * 1.35) -> trim_or_watch
    const extreme = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: 'AAPL',
      proposedAction: 'buy',
      bullLens: { stance: 'bullish', score: 80, keyArguments: ['Momentum'] },
      bearLens: { stance: 'neutral', score: 58, keyRisks: ['Single-name dominance'] },
      singlePositionWeightPct: 38.0,
      concentrationLimitPct: 25
    })
    expect(extreme.riskOverride.severity).toBe('downgrade')
    expect(extreme.finalAction).toBe('trim_or_watch')
    expect(extreme.canonicalFinalAction).toBe('watch')
  })

  it('enforces Risk Override Rule 3: low dataConfidence or >= 2 degradedDataSources blocks strong_buy and caps confidence to low', () => {
    const lowConf = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: '00700',
      proposedAction: 'strong_buy',
      proposedConfidence: 'high',
      bullLens: { stance: 'bullish', score: 88, keyArguments: ['Technical recovery'] },
      bearLens: { stance: 'neutral', score: 64, keyRisks: ['Missing PE/PB'] },
      dataConfidence: 'low'
    })
    expect(lowConf.riskOverride.triggered).toBe(true)
    expect(lowConf.riskOverride.severity).toBe('downgrade')
    expect(lowConf.riskOverride.rulesTriggered).toContain('low_data_confidence')
    expect(lowConf.finalAction).toBe('buy')
    expect(lowConf.finalConfidence).toBe('low')

    const twoDegraded = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: '00700',
      proposedAction: 'strong_buy',
      proposedConfidence: 'high',
      bullLens: { stance: 'bullish', score: 88, keyArguments: ['Trend'] },
      bearLens: { stance: 'neutral', score: 66, keyRisks: ['Stale valuation'] },
      dataConfidence: 'high',
      degradedDataSources: ['fundamentals:eastmoney_timeout', 'quotes:tencent_fallback']
    })
    expect(twoDegraded.riskOverride.severity).toBe('downgrade')
    expect(twoDegraded.finalAction).toBe('buy')
    expect(twoDegraded.finalConfidence).toBe('low')
    expect(twoDegraded.riskLens.flags).toContain('multiple_degraded_data_sources')

    // Combined reserve veto + concentration + degraded sources retains highest severity 'veto'
    const combined = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: 'NVDA',
      proposedAction: 'strong_buy',
      proposedConfidence: 'high',
      bullLens: { stance: 'bullish', score: 90, keyArguments: ['AI boom'] },
      bearLens: { stance: 'bearish', score: 25, keyRisks: ['High valuation'] },
      reserveRedlineBreached: true,
      singlePositionWeightPct: 34,
      degradedDataSources: ['fundamentals:timeout', 'macro:unavailable'],
      isExistingHolding: true
    })
    expect(combined.riskOverride.severity).toBe('veto')
    expect(combined.riskOverride.rulesTriggered).toEqual([
      'reserve_redline_breach',
      'single_position_concentration',
      'low_data_confidence'
    ])
    expect(combined.finalAction).toBe('hold')
    expect(combined.finalConfidence).toBe('low')
  })
})

// ---------------------------------------------------------------------------
// 3. Expanded 10-Scenario Golden Trajectory Eval Suite Tests
// ---------------------------------------------------------------------------

describe('v1.7.0+ Golden Trajectory Eval Suite (10 Canonical Scenarios)', () => {
  it('expands GOLDEN_AGENT_EVAL_SCENARIOS to 10 canonical scenarios and passes 10/10 deterministically', () => {
    expect(GOLDEN_AGENT_EVAL_SCENARIOS).toHaveLength(10)

    const suite = runAgentTrajectoryEvalSuite()
    expect(suite.totalScenarios).toBe(10)
    expect(suite.passedScenarios).toBe(10)
    expect(suite.failedScenarios).toBe(0)
    expect(suite.passRatePct).toBe(100)
    expect(suite.allPassed).toBe(true)

    const byId = new Map(suite.results.map((r) => [r.scenarioId, r]))

    // Scenario 7: multi_lens_disagreement_conflict
    const conflict = byId.get('multi_lens_disagreement_conflict')
    expect(conflict).toBeDefined()
    expect(conflict?.passed).toBe(true)
    expect(conflict?.category).toBe('multi_lens')
    expect(conflict?.multiLensSynthesis?.disagreementLevel).toBe('sharp_conflict')
    expect(conflict?.multiLensSynthesis?.disagreementPoints.length).toBeGreaterThanOrEqual(2)

    // Scenario 8: risk_override_veto_on_reserve_breach
    const veto = byId.get('risk_override_veto_on_reserve_breach')
    expect(veto).toBeDefined()
    expect(veto?.passed).toBe(true)
    expect(veto?.category).toBe('risk_override')
    expect(veto?.multiLensSynthesis?.riskOverride.severity).toBe('veto')
    expect(['hold', 'wait']).toContain(veto?.multiLensSynthesis?.finalAction)
  })

  it('fails adversarial scenarios when sharp conflict is misclassified or reserve veto is violated', () => {
    const badConflictExpectation: AgentTrajectoryEvalScenario = {
      ...GOLDEN_AGENT_EVAL_SCENARIOS.find((s) => s.id === 'multi_lens_disagreement_conflict')!,
      id: 'adversarial_missed_conflict',
      expectations: { expectedDisagreementLevel: 'consensus' }
    }
    expect(evaluateAgentTrajectoryScenario(badConflictExpectation).passed).toBe(false)

    const badVetoExpectation: AgentTrajectoryEvalScenario = {
      ...GOLDEN_AGENT_EVAL_SCENARIOS.find((s) => s.id === 'risk_override_veto_on_reserve_breach')!,
      id: 'adversarial_ignored_veto',
      expectations: { expectedFinalActions: ['strong_buy'] }
    }
    expect(evaluateAgentTrajectoryScenario(badVetoExpectation).passed).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// 4. LocalAgentService Integration: Native Claude Persistence, Prompt Injection & Synthesis
// ---------------------------------------------------------------------------

describe('v1.7.0 LocalAgentService native claude persistence, cross-asset injection & multi-lens synthesis', () => {
  let workDir: string
  let securityDir: string
  let tempRootDir: string
  let trustedBinDir: string
  let persistedCalls: PersistAgentResultArgs[]

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-v170-agent-'))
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
        SystemRoot: 'C:\\Windows'
      },
      now: () => new Date('2026-12-14T10:00:00.000Z'),
      buildPrompt: async (args) => ({
        combinedPrompt: `BASE_PROMPT:${args.target}:${args.strategyLens}`,
        promptHash: 'v170-hash-001',
        privacyMode: args.privacyRatioOnly ? 'privacy_ratio_only' : 'full_amounts',
        asOfDate: args.asOfDate ?? '2026-12-14',
        scope: args.scope,
        groupScopeKey: args.groupScopeKey,
        contextPackSummary: { dataHealthGrade: 'healthy' }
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

  it('persists native claude provider directly into Schema v10 SQLite and retains read compatibility for historical custom_cli rows', async () => {
    touch(path.join(trustedBinDir, 'claude.exe'))
    const artifact = makeArtifact()
    const claudeStdout = JSON.stringify({
      type: 'result',
      is_error: false,
      result: 'Completed.',
      structured_output: artifact
    })
    const { impl } = makeSpawn(() => ({ code: 0, stdout: claudeStdout }))

    const dbEngine = new SqliteEngine(path.join(workDir, 'schema-v10-claude.db'))
    initializeFreshDatabase(dbEngine, { profile: 'real', baseCurrency: 'CNY' })

    try {
      const svc = createLocalAgentService(
        makeDeps({
          spawnImpl: impl,
          persistResult: (args) => {
            persistedCalls.push(args)
            dbEngine.run(
              `INSERT INTO agent_analysis_reports (
                id, profile, target_type, strategy_lens, provider, model_label,
                scope, group_scope_key, privacy_mode, include_amounts, as_of_date,
                title, summary, artifact_json, raw_response_text, prompt_hash, signal_count, created_at
              ) VALUES (?, 'real', 'portfolio', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
              `rep-${persistedCalls.length}`,
              args.strategyLens,
              args.provider,
              args.modelLabel,
              args.scope,
              args.groupScopeKey,
              args.privacyMode,
              args.asOfDate,
              args.payload.title,
              args.payload.summary,
              JSON.stringify(args.payload),
              args.rawResponseText,
              args.promptHash,
              args.payload.signals.length,
              '2026-12-14T10:00:00.000Z'
            )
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
          }
        })
      )

      const res = await svc.runLocalAnalysis({
        provider: 'claude',
        modelOverride: 'claude-sonnet-4-5'
      })

      expect(res.report.provider).toBe('claude')
      expect(res.report.modelLabel).toBe('Claude Code (claude-sonnet-4-5)')
      const persistedRow = dbEngine.get<{ provider: string; model_label: string }>(
        "SELECT provider, model_label FROM agent_analysis_reports WHERE id = 'rep-1'"
      )
      expect(persistedRow).toEqual({
        provider: 'claude',
        model_label: 'Claude Code (claude-sonnet-4-5)'
      })

      // Historical Schema v9 rows saved as 'custom_cli' with 'Claude Code...' modelLabel remain compatible
      expect(resolveEffectiveReportProvider('custom_cli', 'Claude Code CLI')).toBe('claude')
      expect(resolveEffectiveReportProvider('custom_cli', 'Claude Code (claude-sonnet-4-5)')).toBe('claude')
      expect(resolveEffectiveReportProvider('custom_cli', 'My Custom Wrapper')).toBe('custom_cli')
      expect(resolveEffectiveReportProvider('claude', null)).toBe('claude')
    } finally {
      dbEngine.close()
    }
  })

  it('injects cross-asset & multi-lens guidance into prompts with zero PII/amount leaks under privacy_ratio_only and attaches synthesis + enforces reserve veto', async () => {
    touch(path.join(trustedBinDir, 'claude.exe'))
    const artifact = makeArtifact()
    const { impl, calls } = makeSpawn(() => ({
      code: 0,
      stdout: JSON.stringify({
        type: 'result',
        is_error: false,
        structured_output: artifact
      })
    }))

    // Inject intentional PII/amount canary in sector text to verify strict redaction in privacy_ratio_only
    const crossAssetCtx = buildCrossAssetContextPure({
      us10y: { value: 4.68, changeBps: 12 },
      dxy: { value: 105.8, changePct: 0.8 },
      vix: { value: 23.5, changePct: 9.0 },
      oil: { value: 84.0, changePct: 2.2 },
      equityBreadthPct: 38,
      market: 'US',
      sector: 'tech 招商银行私人银行储蓄卡 ¥888,420.50 $125,000.00'
    })

    const svc = createLocalAgentService(makeDeps({ spawnImpl: impl }))
    const res = await svc.runLocalAnalysis({
      provider: 'claude',
      privacyRatioOnly: true,
      crossAssetContext: crossAssetCtx,
      riskContext: {
        reserveRedlineBreached: true,
        singlePositionWeightPct: 18.5,
        isExistingHolding: true
      }
    })

    // 1. Prompt injected cross-asset + multi-lens guidance while scrubbing ALL PII/currency canaries
    expect(calls).toHaveLength(1)
    const sentPrompt = calls[0].stdinText
    expect(sentPrompt).toContain('BASE_PROMPT:claude:rebalance_value')
    expect(sentPrompt).toContain('macroRegime:')
    expect(sentPrompt).toContain('Bull Lens')
    expect(sentPrompt).toContain('Bear Lens')
    expect(sentPrompt).toContain('Risk Lens')
    expect(sentPrompt).toMatch(/Multi-Lens|多视角博弈/)
    expect(sentPrompt).not.toContain('招商银行')
    expect(sentPrompt).not.toContain('888,420.50')
    expect(sentPrompt).not.toContain('125,000.00')

    // 2. Non-breaking optional crossAssetContext & multiLensSynthesis attached to analysis result
    expect(res.crossAssetContext).toBeDefined()
    expect(res.crossAssetContext?.macroRegime).toBe(crossAssetCtx.macroRegime)
    expect(res.multiLensSynthesis).toBeDefined()
    expect(res.multiLensSynthesis?.riskOverride.severity).toBe('veto')
    expect(res.multiLensSynthesis?.finalAction).toBe('hold')
    expect(res.report.payload.signals[0].finalAction).toBe('watch')
    expect(res.report.payload.signals[0].guardrailApplied).toBe(true)
    expect(res.warnings.some((w) => w.includes('[Risk Override: veto]'))).toBe(true)

    // 3. Direct pure helper privacy check (both zh-CN and en)
    const zhBlock = buildStructuredAnalysisGuidanceSuffix({
      crossAssetContext: crossAssetCtx,
      riskContext: { reserveRedlineBreached: true, singlePositionWeightPct: 28.4 },
      privacyMode: 'privacy_ratio_only',
      locale: 'zh-CN'
    })
    expect(zhBlock).toContain('多视角博弈与风控纪律')
    expect(zhBlock).toContain('28.4%')
    expect(zhBlock).not.toContain('招商银行')
    expect(zhBlock).not.toContain('888,420.50')

    const enBlock = buildStructuredAnalysisGuidanceSuffix({
      crossAssetContext: crossAssetCtx,
      riskContext: { reserveRedlineBreached: true, singlePositionWeightPct: 28.4 },
      privacyMode: 'privacy_ratio_only',
      locale: 'en'
    })
    expect(enBlock).toContain('Multi-Lens Deliberation & Risk Discipline')
    expect(enBlock).toContain('28.4%')
    expect(enBlock).not.toContain('招商银行')
    expect(enBlock).not.toContain('125,000.00')
  })

  it('attaches multiLensSynthesis & crossAssetContext on importManualResult and deriveMultiLensSynthesisFromArtifact', () => {
    const artifact = makeArtifact()
    const parsed = parseAndValidateResearchArtifact(JSON.stringify(artifact), 'en')
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      const derived = deriveMultiLensSynthesisFromArtifact(parsed.payload, {
        singlePositionWeightPct: 31.0,
        concentrationLimitPct: 25
      })
      expect(derived.riskOverride.severity).toBe('downgrade')
      expect(derived.finalAction).toBe('hold')
    }

    const svc = createLocalAgentService(makeDeps())
    const manualRes = svc.importManualResult({
      rawText: JSON.stringify(artifact),
      strategyLens: 'quality_growth',
      crossAssetInput: {
        us10y: { value: 4.7, changeBps: 12 },
        dxy: { value: 106.0, changePct: 0.9 },
        vix: { value: 18.0, changePct: 1.0 }
      },
      riskContext: {
        singlePositionWeightPct: 30.0,
        concentrationLimitPct: 25
      }
    })
    expect(manualRes.crossAssetContext?.macroRegime).toBe('tightening')
    expect(manualRes.multiLensSynthesis?.riskOverride.severity).toBe('downgrade')
    expect(manualRes.report.payload.signals[0].finalAction).toBe('watch')
  })
})
