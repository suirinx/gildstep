import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SIGNAL_OUTCOME_HORIZONS,
  type AgentResearchMemoryContext,
  type AgentTechnicalIndicatorContext,
  type DataCapabilityOverview,
  type DecisionSignalRecord,
  type Market,
  type MarketCacheStatus,
  type MarketRegimeSnapshot,
  type OhlcvBarRecord,
  type OhlcvWithIndicatorsResult
} from '../../src/shared/types/domain'
import {
  HORIZON_DAYS,
  SIGNAL_STATS_MIN_SAMPLE,
  addWeekdayTradingDays,
  computeDecisionSignalStats,
  createInitialSignalOutcomes,
  evaluateSignalOutcome
} from '../../src/shared/engine/decisionSignals'
import { buildAnalysisContextPackWithMap } from '../../src/shared/engine/agentContext'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { ensureStorageDirectories, resolveStoragePaths } from '../../src/main/db/profiles'
import { createRepositories } from '../../src/main/db/repositories'
import {
  resolveDefaultBenchmarkCodeForMarket,
  type MarketCacheReadLike
} from '../../src/main/db/repositories/agentResearchRepo'
import {
  buildAgentContextPackFromRepos,
  type OhlcvServiceReadLike
} from '../../src/main/db/repositories/agentContextBuilder'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import { SecurityGuard } from '../../src/main/security/guard'
import {
  MCP_SUPPORTED_TOOLS,
  McpService,
  type DiagnosticsServiceReadLike,
  type McpReposAccess
} from '../../src/main/services/mcp/mcpService'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []
const activeMcps: McpService[] = []

function makeTempDir(prefix = 'hf-v11-mem-mcp-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

afterEach(async () => {
  while (activeMcps.length > 0) {
    await activeMcps.pop()!.stop()
  }
  while (openEngines.length > 0) {
    try {
      openEngines.pop()!.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
})

function makeSyntheticSignalRecord(
  id: string,
  overrides: {
    action?: DecisionSignalRecord['finalAction']
    lens?: DecisionSignalRecord['strategyLens']
    returnBps?: number
    excessReturnBps?: number
    mfeBps?: number
    maeBps?: number
    verdict?: 'hit' | 'miss' | 'neutral' | 'pending'
  } = {}
): DecisionSignalRecord {
  const verdict = overrides.verdict ?? 'hit'
  const returnBps = overrides.returnBps ?? 400
  const excessReturnBps = overrides.excessReturnBps ?? 150
  const mfeBps = overrides.mfeBps ?? 600
  const maeBps = overrides.maeBps ?? -120
  const outcomes = createInitialSignalOutcomes('2026-09-01')
  for (const h of SIGNAL_OUTCOME_HORIZONS) {
    if (verdict !== 'pending') {
      outcomes[h] = {
        ...outcomes[h],
        observedDate: outcomes[h].targetDate,
        observedPriceScaled: toScaledPrice(104),
        baselinePriceScaled: toScaledPrice(100),
        returnBps,
        benchmarkCode: 'CSI300',
        benchmarkReturnBps: returnBps - excessReturnBps,
        excessReturnBps,
        mfeBps,
        maeBps,
        verdict,
        evaluatedAt: '2026-12-01T08:00:00.000Z'
      }
    }
  }
  return {
    id,
    reportId: `rep-${id}`,
    symbol: '510300',
    name: '沪深300ETF',
    market: 'CN_ETF',
    strategyLens: overrides.lens ?? 'rebalance_value',
    rawScore: 80,
    adjustedScore: 80,
    rawAction: overrides.action ?? 'buy',
    finalAction: overrides.action ?? 'buy',
    guardrailApplied: false,
    guardrailReason: null,
    confidence: 'high',
    thesis: 'Valuation thesis',
    invalidationCondition: 'Break support',
    status: 'active',
    statusReason: null,
    supersededBySignalId: null,
    entryDate: '2026-09-01',
    entryPriceScaled: toScaledPrice(100),
    targetPriceScaled: toScaledPrice(115),
    stopLossPriceScaled: toScaledPrice(92),
    expiresAtDate: '2026-10-01',
    outcomes,
    createdAt: '2026-09-01T08:00:00.000Z',
    updatedAt: '2026-09-01T08:00:00.000Z'
  }
}

describe('v0.11.0 Decision Signals: 3d/7d/30d/60d Trading-Day Evaluation, Excess Return, MFE/MAE & Sample Sufficiency', () => {
  it('advances weekday trading days skipping weekends and seeds all 4 horizons cleanly', () => {
    expect(HORIZON_DAYS).toEqual({ '3d': 3, '7d': 7, '30d': 30, '60d': 60 })
    // 2026-09-04 is Friday -> +1 trading day is Monday 2026-09-07; +3 trading days is Wednesday 2026-09-09
    expect(addWeekdayTradingDays('2026-09-04', 1)).toBe('2026-09-07')
    expect(addWeekdayTradingDays('2026-09-04', 3)).toBe('2026-09-09')
    // 2026-09-01 is Tuesday -> +7 trading days is Thursday 2026-09-10
    expect(addWeekdayTradingDays('2026-09-01', 7)).toBe('2026-09-10')

    const seeded = createInitialSignalOutcomes('2026-09-04')
    expect(Object.keys(seeded).sort()).toEqual(['30d', '3d', '60d', '7d'])
    expect(seeded['3d'].targetDate).toBe('2026-09-09')
    expect(seeded['3d'].calendarMode).toBe('trading_day')
    expect(seeded['60d'].calendarMode).toBe('trading_day')
    // Never lands on Saturday (6) or Sunday (0)
    for (const h of SIGNAL_OUTCOME_HORIZONS) {
      const dow = new Date(`${seeded[h].targetDate}T00:00:00Z`).getUTCDay()
      expect(dow).not.toBe(0)
      expect(dow).not.toBe(6)
    }
  })

  it('uses authoritative baselinePriceScaled, computes benchmark excessReturnBps and directional MFE/MAE with proper clamping', () => {
    // Bullish signal: Agent wished entryPriceScaled=90, actual market baselinePriceScaled=100, observed=108 (+800 bps)
    // Benchmark moved 1000 -> 1030 (+300 bps) => excess = +500 bps
    // Window high=112 (+1200 bps MFE), low=96 (-400 bps MAE)
    const bull = evaluateSignalOutcome({
      action: 'buy',
      entryPriceScaled: toScaledPrice(90),
      baselinePriceScaled: toScaledPrice(100),
      observedPriceScaled: toScaledPrice(108),
      horizon: '30d',
      targetDate: '2026-10-13',
      observedDate: '2026-10-13',
      calendarMode: 'trading_day',
      benchmarkCode: 'CSI300',
      benchmarkEntryPriceScaled: toScaledPrice(1000),
      benchmarkObservedPriceScaled: toScaledPrice(1030),
      windowHighPriceScaled: toScaledPrice(112),
      windowLowPriceScaled: toScaledPrice(96)
    })
    expect(bull.verdict).toBe('hit')
    expect(bull.baselinePriceScaled).toBe(toScaledPrice(100))
    expect(bull.returnBps).toBe(800)
    expect(bull.benchmarkReturnBps).toBe(300)
    expect(bull.excessReturnBps).toBe(500)
    expect(bull.mfeBps).toBe(1200)
    expect(bull.maeBps).toBe(-400)

    // Bearish signal: baseline=100, observed=92 (-800 bps -> HIT), benchmark=-200 bps => excess = -600 bps
    // Window high=105 (adverse +5% => MAE=-500), low=88 (favorable -12% => MFE=+1200)
    const bear = evaluateSignalOutcome({
      action: 'sell',
      entryPriceScaled: toScaledPrice(100),
      baselinePriceScaled: toScaledPrice(100),
      observedPriceScaled: toScaledPrice(92),
      horizon: '60d',
      targetDate: '2026-11-24',
      observedDate: '2026-11-24',
      benchmarkCode: 'SP500',
      benchmarkEntryPriceScaled: toScaledPrice(5000),
      benchmarkObservedPriceScaled: toScaledPrice(4900),
      windowHighPriceScaled: toScaledPrice(105),
      windowLowPriceScaled: toScaledPrice(88)
    })
    expect(bear.verdict).toBe('hit')
    expect(bear.returnBps).toBe(-800)
    expect(bear.benchmarkReturnBps).toBe(-200)
    expect(bear.excessReturnBps).toBe(-600)
    expect(bear.mfeBps).toBe(1200)
    expect(bear.maeBps).toBe(-500)

    // Clamping check: bullish straight drop (high=98 < base=100) => MFE clamped to 0, MAE=-1500
    const straightDrop = evaluateSignalOutcome({
      action: 'strong_buy',
      entryPriceScaled: toScaledPrice(100),
      observedPriceScaled: toScaledPrice(85),
      horizon: '7d',
      targetDate: '2026-09-10',
      observedDate: '2026-09-10',
      windowHighPriceScaled: toScaledPrice(98),
      windowLowPriceScaled: toScaledPrice(85)
    })
    expect(straightDrop.mfeBps).toBe(0)
    expect(straightDrop.maeBps).toBe(-1500)

    // Clamping check: bullish straight rally (low=102 > base=100) => MAE clamped to 0, MFE=+1500
    const straightRally = evaluateSignalOutcome({
      action: 'buy',
      entryPriceScaled: toScaledPrice(100),
      observedPriceScaled: toScaledPrice(115),
      horizon: '7d',
      targetDate: '2026-09-10',
      observedDate: '2026-09-10',
      windowHighPriceScaled: toScaledPrice(115),
      windowLowPriceScaled: toScaledPrice(102)
    })
    expect(straightRally.mfeBps).toBe(1500)
    expect(straightRally.maeBps).toBe(0)
  })

  it('computes avgExcessReturnBps, avgMfeBps, avgMaeBps and sampleSufficient threshold (<10 vs >=10)', () => {
    expect(SIGNAL_STATS_MIN_SAMPLE).toBe(10)

    const nineSignals = Array.from({ length: 9 }, (_, i) =>
      makeSyntheticSignalRecord(`s-${i}`, {
        returnBps: 500,
        excessReturnBps: 200,
        mfeBps: 700,
        maeBps: -150
      })
    )
    const stats9 = computeDecisionSignalStats(nineSignals)
    expect(stats9.byHorizon['60d'].evaluatedCount).toBe(9)
    expect(stats9.byHorizon['60d'].sampleSufficient).toBe(false)
    expect(stats9.byAction.buy.sampleSufficient).toBe(false)
    expect(stats9.byStrategyLens.rebalance_value.sampleSufficient).toBe(false)
    expect(stats9.byHorizon['60d'].avgExcessReturnBps).toBe(200)
    expect(stats9.byHorizon['60d'].avgMfeBps).toBe(700)
    expect(stats9.byHorizon['60d'].avgMaeBps).toBe(-150)

    const tenSignals = [
      ...nineSignals,
      makeSyntheticSignalRecord('s-9', {
        returnBps: 1500,
        excessReturnBps: 1200,
        mfeBps: 1700,
        maeBps: -50
      })
    ]
    const stats10 = computeDecisionSignalStats(tenSignals)
    expect(stats10.byHorizon['60d'].evaluatedCount).toBe(10)
    expect(stats10.byHorizon['60d'].sampleSufficient).toBe(true)
    expect(stats10.byAction.buy.sampleSufficient).toBe(true)
    expect(stats10.byStrategyLens.rebalance_value.sampleSufficient).toBe(true)
    // (9 * 200 + 1200) / 10 = 300
    expect(stats10.byHorizon['60d'].avgExcessReturnBps).toBe(300)
    // (9 * 700 + 1700) / 10 = 800
    expect(stats10.byHorizon['60d'].avgMfeBps).toBe(800)
    // (9 * -150 + -50) / 10 = -140
    expect(stats10.byHorizon['60d'].avgMaeBps).toBe(-140)
  })
})

describe('v0.11.0 Research Memory Persistence, Authoritative Baseline, 30d Sync, Anti-Lookahead & Privacy Redaction', () => {
  it('persists research_memory_entries, enforces authoritative market baseline, evaluates 60d/excess/MFE/MAE, syncs 30d verdict, and enforces anti-lookahead + privacy redaction', () => {
    expect(resolveDefaultBenchmarkCodeForMarket('CN_ETF')).toBe('CSI300')
    expect(resolveDefaultBenchmarkCodeForMarket('HK')).toBe('HSI')
    expect(resolveDefaultBenchmarkCodeForMarket('US')).toBe('SP500')
    expect(resolveDefaultBenchmarkCodeForMarket('JP')).toBe('N225')
    expect(resolveDefaultBenchmarkCodeForMarket('KR')).toBe('KOSPI')
    expect(resolveDefaultBenchmarkCodeForMarket('GOLD_CN')).toBe('GOLD_CN')
    expect(resolveDefaultBenchmarkCodeForMarket('GOLD_INTL')).toBe('GOLD_INTL')

    const dir = makeTempDir('hf-v11-mem-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const nowDate = new Date('2026-12-10T09:00:00.000Z')
    const repos = createRepositories(engine, { nowProvider: () => nowDate })

    const acc = repos.portfolio.upsertAccount({
      name: 'Secret Account 8362517',
      institution: 'Broker 8362517',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    const asset = repos.portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '沪深300ETF 8362517',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: 'grp-default-invest'
    })
    repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-08-01',
      accountId: acc.id,
      assetId: asset.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty(1000),
      unitPriceScaled: toScaledPrice(4.0),
      grossAmountMinor: toMinorUnits(4000, 'CNY'),
      currency: 'CNY',
      txFxRateMicros: 1_000_000
    })

    // Seed authoritative market bars via duck-typed MarketCacheReadLike
    const bars510300: OhlcvBarRecord[] = [
      {
        market: 'CN_ETF',
        symbol: '510300',
        adjMode: 'qfq',
        barDate: '2026-09-01', // entryDate authoritative close = 4.00
        openScaled: toScaledPrice(3.98),
        highScaled: toScaledPrice(4.05),
        lowScaled: toScaledPrice(3.95),
        closeScaled: toScaledPrice(4.0),
        adjCloseScaled: toScaledPrice(4.0),
        volume: 1000000,
        turnoverMinor: null,
        currency: 'CNY',
        source: 'test_cache',
        fetchedAt: '2026-09-01T08:00:00.000Z'
      },
      {
        market: 'CN_ETF',
        symbol: '510300',
        adjMode: 'qfq',
        barDate: '2026-09-04', // +3 trading days (Tue Sep 1 -> Fri Sep 4)
        openScaled: toScaledPrice(4.08),
        highScaled: toScaledPrice(4.3), // intra-window high
        lowScaled: toScaledPrice(3.84), // intra-window low (-400 bps)
        closeScaled: toScaledPrice(4.2), // +500 bps
        adjCloseScaled: toScaledPrice(4.2),
        volume: 1200000,
        turnoverMinor: null,
        currency: 'CNY',
        source: 'test_cache',
        fetchedAt: '2026-09-04T08:00:00.000Z'
      },
      {
        market: 'CN_ETF',
        symbol: '510300',
        adjMode: 'qfq',
        barDate: '2026-09-10', // +7 trading days
        openScaled: toScaledPrice(4.25),
        highScaled: toScaledPrice(4.4),
        lowScaled: toScaledPrice(4.15),
        closeScaled: toScaledPrice(4.32), // +800 bps
        adjCloseScaled: toScaledPrice(4.32),
        volume: 1100000,
        turnoverMinor: null,
        currency: 'CNY',
        source: 'test_cache',
        fetchedAt: '2026-09-10T08:00:00.000Z'
      },
      {
        market: 'CN_ETF',
        symbol: '510300',
        adjMode: 'qfq',
        barDate: '2026-10-13', // +30 trading days from 2026-09-01
        openScaled: toScaledPrice(4.45),
        highScaled: toScaledPrice(4.8), // +2000 bps MFE
        lowScaled: toScaledPrice(4.3),
        closeScaled: toScaledPrice(4.6), // +1500 bps
        adjCloseScaled: toScaledPrice(4.6),
        volume: 1300000,
        turnoverMinor: null,
        currency: 'CNY',
        source: 'test_cache',
        fetchedAt: '2026-10-13T08:00:00.000Z'
      },
      {
        market: 'CN_ETF',
        symbol: '510300',
        adjMode: 'qfq',
        barDate: '2026-11-24', // +60 trading days from 2026-09-01
        openScaled: toScaledPrice(4.7),
        highScaled: toScaledPrice(5.0), // +2500 bps MFE
        lowScaled: toScaledPrice(4.6),
        closeScaled: toScaledPrice(4.8), // +2000 bps
        adjCloseScaled: toScaledPrice(4.8),
        volume: 1400000,
        turnoverMinor: null,
        currency: 'CNY',
        source: 'test_cache',
        fetchedAt: '2026-11-24T08:00:00.000Z'
      }
    ]
    const barsCsi300: OhlcvBarRecord[] = [
      {
        market: 'CN_A',
        symbol: '000300',
        adjMode: 'qfq',
        barDate: '2026-09-01',
        openScaled: toScaledPrice(4000),
        highScaled: toScaledPrice(4020),
        lowScaled: toScaledPrice(3980),
        closeScaled: toScaledPrice(4000),
        adjCloseScaled: toScaledPrice(4000),
        volume: 100,
        turnoverMinor: null,
        currency: 'CNY',
        source: 'test_cache',
        fetchedAt: '2026-09-01T08:00:00.000Z'
      },
      {
        market: 'CN_A',
        symbol: '000300',
        adjMode: 'qfq',
        barDate: '2026-09-04',
        openScaled: toScaledPrice(4040),
        highScaled: toScaledPrice(4060),
        lowScaled: toScaledPrice(4020),
        closeScaled: toScaledPrice(4080), // +200 bps
        adjCloseScaled: toScaledPrice(4080),
        volume: 100,
        turnoverMinor: null,
        currency: 'CNY',
        source: 'test_cache',
        fetchedAt: '2026-09-04T08:00:00.000Z'
      },
      {
        market: 'CN_A',
        symbol: '000300',
        adjMode: 'qfq',
        barDate: '2026-10-13',
        openScaled: toScaledPrice(4150),
        highScaled: toScaledPrice(4220),
        lowScaled: toScaledPrice(4120),
        closeScaled: toScaledPrice(4200), // +500 bps
        adjCloseScaled: toScaledPrice(4200),
        volume: 100,
        turnoverMinor: null,
        currency: 'CNY',
        source: 'test_cache',
        fetchedAt: '2026-10-13T08:00:00.000Z'
      },
      {
        market: 'CN_A',
        symbol: '000300',
        adjMode: 'qfq',
        barDate: '2026-11-24',
        openScaled: toScaledPrice(4300),
        highScaled: toScaledPrice(4450),
        lowScaled: toScaledPrice(4280),
        closeScaled: toScaledPrice(4400), // +1000 bps
        adjCloseScaled: toScaledPrice(4400),
        volume: 100,
        turnoverMinor: null,
        currency: 'CNY',
        source: 'test_cache',
        fetchedAt: '2026-11-24T08:00:00.000Z'
      }
    ]

    const mockMarketCache: MarketCacheReadLike = {
      getBars: ({ market, symbol, fromDate, toDate }) => {
        const pool =
          market === 'CN_ETF' && symbol === '510300'
            ? bars510300
            : market === 'CN_A' && symbol === '000300'
              ? barsCsi300
              : []
        return pool.filter(
          (b) => (!fromDate || b.barDate >= fromDate) && (!toDate || b.barDate <= toDate)
        )
      },
      addTradingDays: (_market, startDate, tradingDays) => ({
        targetDate: addWeekdayTradingDays(startDate, tradingDays),
        calendarMode: 'trading_day'
      })
    }
    repos.portfolio.agentResearch.setMarketCache(mockMarketCache)

    // Save signal on 2026-09-01 with Agent's wishful entryPriceScaled=3.50 (actual market baseline=4.00!)
    const saved = repos.portfolio.agentResearch.saveAnalysisResult({
      payload: {
        schemaVersion: 1,
        title: 'Sep 1 Research 8362517',
        summary: 'Summary 8362517',
        marketRegime: 'Balanced',
        portfolioDiagnosis: [],
        actionPlan: [],
        riskWarnings: [],
        signals: [
          {
            symbol: '510300',
            name: '沪深300ETF',
            market: 'CN_ETF',
            rawScore: 82,
            adjustedScore: 82,
            rawAction: 'buy',
            finalAction: 'buy',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'high',
            horizonDays: 60,
            thesis: 'Private thesis containing canary 8362517',
            catalysts: ['Earnings recovery'],
            risks: ['Macro volatility 8362517'],
            invalidationCondition: 'Close below 8362517 support',
            entryPriceScaled: toScaledPrice(3.5), // wishful!
            targetPriceScaled: toScaledPrice(5.0),
            stopLossPriceScaled: toScaledPrice(3.6)
          }
        ],
        disclaimer: 'Reference only'
      },
      warnings: [],
      provider: 'agy',
      modelLabel: 'local',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'full_amounts',
      includeAmounts: true,
      asOfDate: '2026-09-01',
      rawResponseText: null,
      promptHash: 'h-sep1',
      contextPackSummary: null
    })

    expect(saved.signals).toHaveLength(1)
    const sigId = saved.signals[0].id
    // Agent's entryPriceScaled is recorded, while outcome baseline_price_scaled is authoritative 4.00!
    expect(saved.signals[0].entryPriceScaled).toBe(toScaledPrice(3.5))
    expect(saved.signals[0].outcomes['3d'].baselinePriceScaled).toBe(toScaledPrice(4.0))
    expect(saved.signals[0].outcomes['60d'].benchmarkCode).toBe('CSI300')
    expect(saved.signals[0].outcomes['60d'].calendarMode).toBe('trading_day')

    // Research memory auto-inserted on saveAnalysisResult
    const memBeforeEval = repos.portfolio.agentResearch.listResearchMemory({ symbol: '510300' })
    expect(memBeforeEval).toHaveLength(1)
    expect(memBeforeEval[0].thesisSummary).toContain('8362517')
    expect(memBeforeEval[0].invalidationCondition).toContain('8362517')
    expect(memBeforeEval[0].keyCatalysts).toEqual(['Earnings recovery'])
    expect(memBeforeEval[0].keyRisks).toEqual(['Macro volatility 8362517'])
    expect(memBeforeEval[0].outcome30dVerdict).toBeNull()

    // Save a FUTURE report on 2026-11-15 to verify anti-lookahead filtering
    repos.portfolio.agentResearch.saveAnalysisResult({
      payload: {
        schemaVersion: 1,
        title: 'Future Nov 15 Report',
        summary: 'Future summary',
        marketRegime: 'Risk On',
        portfolioDiagnosis: [],
        actionPlan: [],
        riskWarnings: [],
        signals: [
          {
            symbol: '510300',
            name: '沪深300ETF',
            market: 'CN_ETF',
            rawScore: 72,
            adjustedScore: 72,
            rawAction: 'buy',
            finalAction: 'buy',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'medium',
            horizonDays: 30,
            thesis: 'Future thesis Nov 15 MUST NOT LEAK to Oct 20',
            catalysts: [],
            risks: [],
            invalidationCondition: null,
            entryPriceScaled: toScaledPrice(4.7)
          }
        ],
        disclaimer: 'Reference only'
      },
      warnings: [],
      provider: 'agy',
      modelLabel: 'local',
      strategyLens: 'quality_growth',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'full_amounts',
      includeAmounts: true,
      asOfDate: '2026-11-15',
      rawResponseText: null,
      promptHash: 'h-nov15',
      contextPackSummary: null
    })

    // Simulate legacy signal missing '60d' row by deleting its '60d' outcome before evaluateOutcomes
    engine.run(`DELETE FROM decision_signal_outcomes WHERE signal_id = ? AND horizon = '60d'`, sigId)

    // Evaluate all 4 horizons as of 2026-12-01
    const evalRes = repos.portfolio.agentResearch.evaluateOutcomes({
      asOfDate: '2026-12-01',
      signalIds: [sigId]
    })
    expect(evalRes.evaluatedSignalsCount).toBe(1)
    expect(evalRes.updatedHorizonsCount).toBe(4)

    const evaluated = repos.portfolio.agentResearch.getSignal(sigId)!
    // 3d: close 4.20 vs authoritative baseline 4.00 => +500 bps (NOT +2000 bps from wishful 3.50!)
    expect(evaluated.outcomes['3d'].verdict).toBe('hit')
    expect(evaluated.outcomes['3d'].returnBps).toBe(500)
    expect(evaluated.outcomes['3d'].benchmarkReturnBps).toBe(200)
    expect(evaluated.outcomes['3d'].excessReturnBps).toBe(300)
    expect(evaluated.outcomes['3d'].mfeBps).toBe(750) // (4.30-4.00)/4.00
    expect(evaluated.outcomes['3d'].maeBps).toBe(-400) // (3.84-4.00)/4.00

    // 30d: close 4.60 vs 4.00 => +1500 bps; CSI300 +500 bps => excess +1000 bps
    expect(evaluated.outcomes['30d'].verdict).toBe('hit')
    expect(evaluated.outcomes['30d'].returnBps).toBe(1500)
    expect(evaluated.outcomes['30d'].excessReturnBps).toBe(1000)
    expect(evaluated.outcomes['30d'].mfeBps).toBe(2000)

    // 60d: auto-backfilled and evaluated! close 4.80 vs 4.00 => +2000 bps; CSI300 +1000 bps => excess +1000 bps
    expect(evaluated.outcomes['60d'].verdict).toBe('hit')
    expect(evaluated.outcomes['60d'].returnBps).toBe(2000)
    expect(evaluated.outcomes['60d'].excessReturnBps).toBe(1000)
    expect(evaluated.outcomes['60d'].mfeBps).toBe(2500)

    // 30d verdict & return_bps synced back into research_memory_entries!
    const memAfterEval = repos.portfolio.agentResearch.listResearchMemory({
      symbol: '510300',
      strategyLens: 'rebalance_value'
    })
    expect(memAfterEval).toHaveLength(1)
    expect(memAfterEval[0].outcome30dVerdict).toBe('hit')
    expect(memAfterEval[0].outcome30dReturnBps).toBe(1500)

    // Build context pack as of 2026-10-20 with mock OhlcvService -> anti-lookahead excludes 2026-11-15 memory!
    const mockOhlcvService: OhlcvServiceReadLike = {
      getOhlcvWithIndicators: ({ symbol, market, adjMode }) => ({
        symbol,
        market,
        currency: 'CNY',
        adjMode: adjMode ?? 'qfq',
        bars: [],
        series: [],
        lastSyncedAt: '2026-10-20T08:00:00.000Z',
        source: 'eastmoney',
        snapshot: {
          symbol,
          market,
          adjMode: adjMode ?? 'qfq',
          barCount: 60,
          asOfDate: '2026-10-20',
          latestClose: 8362.517,
          ma5: 8362.517,
          ma10: 4.4,
          ma20: 4.3,
          ma60: 4.1,
          maAlignment: 'bullish_aligned',
          biasMa5Pct: 1.2,
          biasMa20Pct: 3.5,
          overextendedAboveMa5: false,
          rsi14: 58.4,
          rsiZone: 'neutral',
          macdDif: 0.12,
          macdDea: 0.08,
          macdHist: 0.08,
          macdCross: 'golden_cross',
          bollUpper: 4.8,
          bollMid: 4.3,
          bollLower: 3.8,
          bollPositionPct: 62.5,
          atr14: 0.09,
          atrPct: 1.95,
          volumeRatio5d: 1.35,
          volumeRatio20d: 1.2,
          support60d: 3.84,
          resistance60d: 4.8,
          high180d: 4.9,
          low180d: 3.7,
          drawdownFrom180dHighPct: -6.12,
          buyZoneSignal: 'trend_pullback'
        }
      }),
      getMarketRegimeSnapshot: () => ({
        asOfDate: '2026-10-20',
        regime: 'risk_on',
        advancingCount: 2,
        decliningCount: 0,
        totalIndices: 2,
        breadthPct: 100,
        indices: [
          {
            code: 'CSI300',
            name: '沪深300',
            symbol: '000300',
            market: 'CN_A',
            currency: 'CNY',
            asOfDate: '2026-10-20',
            latestClose: 8362.517,
            return5dPct: 1.8,
            return20dPct: 5.0,
            rsi14: 61.2,
            aboveMa20: true,
            aboveMa60: true,
            trend: 'uptrend'
          }
        ]
      })
    }

    // 1. Privacy ratio-only pack on 2026-10-20
    const privacyBuilt = buildAgentContextPackFromRepos(
      { portfolio: repos.portfolio, obligations: repos.obligations, ohlcvService: mockOhlcvService },
      { asOfDate: '2026-10-20', privacyRatioOnly: true, strategyLens: 'rebalance_value' },
      { now: () => nowDate }
    )
    expect(privacyBuilt.pack.redactionAudit.forbiddenKeysFound).toEqual([])
    expect(privacyBuilt.pack.technicalSnapshots).toHaveLength(1)
    expect(privacyBuilt.pack.technicalSnapshots![0].buyZoneSignal).toBe('trend_pullback')
    // Anti-lookahead: ONLY Sep 1 memory present, Nov 15 memory excluded!
    expect(privacyBuilt.pack.researchMemory).toHaveLength(1)
    expect(privacyBuilt.pack.researchMemory![0].asOfDate).toBe('2026-09-01')
    expect(privacyBuilt.pack.researchMemory![0].outcome30dVerdict).toBe('hit')
    expect(privacyBuilt.pack.researchMemory![0].outcome30dReturnBps).toBe(1500)
    // Privacy: thesisSummary & invalidationCondition omitted, latestClose stripped to null!
    expect(privacyBuilt.pack.researchMemory![0].thesisSummary).toBeUndefined()
    expect(privacyBuilt.pack.researchMemory![0].invalidationCondition).toBeUndefined()
    expect(privacyBuilt.pack.marketRegimeSnapshot?.indices[0].latestClose).toBeNull()
    const privacySerialized = JSON.stringify(privacyBuilt.pack)
    expect(privacySerialized).not.toContain('8362517')
    expect(privacySerialized).not.toContain('8362.517')
    expect(privacySerialized).not.toContain('Future thesis Nov 15')

    // 2. Full-amounts pack on 2026-10-20 keeps thesisSummary & latestClose while still enforcing anti-lookahead
    const fullBuilt = buildAgentContextPackFromRepos(
      { portfolio: repos.portfolio, obligations: repos.obligations, ohlcvService: mockOhlcvService },
      { asOfDate: '2026-10-20', includeAmounts: true, privacyRatioOnly: false, strategyLens: 'rebalance_value' },
      { now: () => nowDate }
    )
    expect(fullBuilt.pack.researchMemory).toHaveLength(1)
    expect(fullBuilt.pack.researchMemory![0].thesisSummary).toContain('8362517')
    expect(fullBuilt.pack.marketRegimeSnapshot?.indices[0].latestClose).toBe(8362.517)
  })

  it('maps non-canonical symbols consistently across holdings, technicalSnapshots, and researchMemory in privacy_ratio_only mode', () => {
    const customSym = 'SECRET BANK 8362517'
    const techSnap: AgentTechnicalIndicatorContext = {
      symbol: customSym,
      market: 'CN_A',
      asOfDate: '2026-12-10',
      maAlignment: 'bullish_aligned',
      biasMa5Pct: 1.0,
      biasMa20Pct: 2.5,
      overextendedAboveMa5: false,
      rsi14: 55,
      rsiZone: 'neutral',
      macdCross: 'none',
      volumeRatio5d: 1.1,
      drawdownFrom180dHighPct: -3.2,
      buyZoneSignal: 'neutral'
    }
    const mem: AgentResearchMemoryContext = {
      symbol: customSym,
      market: 'CN_A',
      strategyLens: 'rebalance_value',
      asOfDate: '2026-11-01',
      action: 'buy',
      adjustedScore: 76,
      thesisSummary: 'Private memo 8362517',
      invalidationCondition: 'Stop 8362517',
      outcome30dVerdict: 'hit',
      outcome30dReturnBps: 650
    }
    const regime: MarketRegimeSnapshot = {
      asOfDate: '2026-12-10',
      regime: 'balanced',
      advancingCount: 1,
      decliningCount: 1,
      totalIndices: 2,
      breadthPct: 50,
      indices: [
        {
          code: 'SP500',
          name: 'S&P 500',
          symbol: '^GSPC',
          market: 'US',
          currency: 'USD',
          asOfDate: '2026-12-10',
          latestClose: 8362.517,
          return5dPct: 0.5,
          return20dPct: 2.1,
          rsi14: 56,
          aboveMa20: true,
          aboveMa60: true,
          trend: 'uptrend'
        }
      ]
    }

    const { pack } = buildAnalysisContextPackWithMap({
      generatedAt: '2026-12-10T08:00:00.000Z',
      asOfDate: '2026-12-10',
      scope: 'investment',
      groupScopeKey: 'ALL',
      baseCurrency: 'CNY',
      strategyLens: 'rebalance_value',
      privacyRatioOnly: true,
      summary: {
        scope: 'investment',
        groupScopeKey: 'ALL',
        baseCurrency: 'CNY',
        displayCurrency: 'CNY',
        displayFxRateMicros: 1_000_000,
        asOf: '2026-12-10',
        totalAssetsBaseMinor: 8362517,
        totalLiabilitiesBaseMinor: 0,
        netWorthBaseMinor: 8362517,
        cashTotalBaseMinor: 100000,
        cashFrozenBaseMinor: 0,
        cashAvailableBaseMinor: 100000,
        creditCardDebtBaseMinor: 0,
        otherLiabilitiesBaseMinor: 0,
        dailyChangeBaseMinor: null,
        dailyChangeRatio: null,
        attribution: {
          pricePnlBaseMinor: 0,
          fxPnlBaseMinor: 0,
          dividendBaseMinor: 0,
          uncapitalizedFeeBaseMinor: 0,
          totalNetPnlBaseMinor: 0
        },
        xirr: { rate: null, status: 'too_short' },
        twr: { points: [], cumulativeTwr: null, maxDrawdown: null, hasBreaks: false },
        assetClassBreakdown: [],
        currencyExposure: []
      },
      positions: [
        {
          assetId: 'ast-secret',
          accountId: 'acc-1',
          effectiveGroupId: 'grp-1',
          includeInInvestment: true,
          asset: {
            id: 'ast-secret',
            symbol: customSym,
            market: 'CN_A',
            assetClass: 'equity_cn',
            name: 'Secret Name 8362517',
            currency: 'CNY',
            priceUnit: 'share',
            quoteMode: 'manual',
            trackingMode: 'ledger',
            lotSizeScaled: 100_000_000,
            allowFractional: true,
            minTradeMinor: 0,
            defaultFeeBps: 0,
            includeInInvestment: true,
            accountId: 'acc-1',
            groupId: 'grp-1',
            metadataJson: null,
            archived: false
          },
          quantityScaled: 100_000_000,
          pendingBuyAmountMinor: 0,
          avgCostUnitPriceScaled: 8362517,
          costBasisMinor: 8362517,
          costBasisBaseMinor: 8362517,
          marketPriceScaled: 8362517,
          priceSource: 'manual',
          priceUnit: 'share',
          quoteAt: '2026-12-10T07:00:00Z',
          navDate: null,
          isManualOverride: false,
          marketValueMinor: 8362517,
          marketValueBaseMinor: 8362517,
          fxRateToBaseMicros: 1_000_000,
          missingPrice: false,
          missingFx: false,
          pricePnlBaseMinor: 0,
          fxPnlBaseMinor: 0,
          dividendBaseMinor: 0,
          uncapitalizedFeeBaseMinor: 0,
          realizedPnlBaseMinor: 0,
          unrealizedPnlBaseMinor: 0,
          totalNetPnlBaseMinor: 0,
          returnRatio: 0.05
        }
      ],
      watchlist: [],
      riskExposure: {
        scope: 'investment',
        groupScopeKey: 'ALL',
        asOfDate: '2026-12-10',
        baseCurrency: 'CNY',
        overallStatus: 'normal',
        valuationComplete: true,
        fxQualityComplete: true,
        totalValuedAssetsBaseMinor: 8362517,
        flags: [],
        marketExposure: [],
        currencyExposure: [],
        assetClassExposure: []
      },
      cashMetrics: {
        familyRealInvestableBaseMinor: 100000,
        personalRealInvestableBaseMinor: 100000,
        totalMandatoryReservedBaseMinor: 0,
        accountShortfalls: [],
        reservedByAccountCurrency: {}
      },
      reserveWindowDays: 30,
      recentIntel: [],
      dataHealthGrade: 'healthy',
      valuationCoveragePct: 100,
      technicalSnapshots: [techSnap],
      researchMemory: [mem],
      marketRegimeSnapshot: regime
    })

    expect(pack.redactionAudit.forbiddenKeysFound).toEqual([])
    expect(pack.holdings[0].symbol).toBe('ASSET-1')
    expect(pack.technicalSnapshots![0].symbol).toBe('ASSET-1')
    expect(pack.researchMemory![0].symbol).toBe('ASSET-1')
    expect(pack.marketRegimeSnapshot!.indices[0].latestClose).toBeNull()
    const serialized = JSON.stringify(pack)
    expect(serialized).not.toContain('8362517')
    expect(serialized).not.toContain('8362.517')
  })
})

describe('v0.11.0 Guarded Read-Only MCP Server (15 Tools, Privacy Canary 8362517 & Lock Revocation)', () => {
  it('registers all 15 read-only tools, enforces privacy canary 8362517 & lock/mid-flight revocation, and degrades gracefully without optional services', async () => {
    expect(MCP_SUPPORTED_TOOLS).toHaveLength(46)
    const newTools = [
      'get_instrument_dossier',
      'get_ohlcv_indicators',
      'get_signal_evaluation_stats',
      'get_research_memory',
      'get_market_regime_snapshot',
      'get_data_diagnostics'
    ] as const
    for (const tool of newTools) {
      expect(MCP_SUPPORTED_TOOLS).toContain(tool)
    }

    const dir = makeTempDir('hf-v11-mcp-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const nowDate = new Date('2026-12-10T09:00:00.000Z')
    const repos = createRepositories(engine, { nowProvider: () => nowDate })

    const acc = repos.portfolio.upsertAccount({
      name: 'Private Broker 8362517',
      institution: 'Canary Bank 8362517',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    const asset = repos.portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: 'CSI300 ETF Canary 8362517',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: 'grp-default-invest'
    })
    repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-10-01',
      accountId: acc.id,
      assetId: asset.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(83.62517),
      grossAmountMinor: 8362517,
      currency: 'CNY',
      txFxRateMicros: 1_000_000
    })

    repos.portfolio.agentResearch.saveAnalysisResult({
      payload: {
        schemaVersion: 1,
        title: 'Dossier Report 8362517',
        summary: 'Confidential summary 8362517',
        marketRegime: 'Regime 8362517',
        portfolioDiagnosis: ['Diag 8362517'],
        actionPlan: ['Plan 8362517'],
        riskWarnings: ['Warn 8362517'],
        signals: [
          {
            symbol: '510300',
            name: 'CSI300 ETF Canary 8362517',
            market: 'CN_ETF',
            rawScore: 80,
            adjustedScore: 80,
            rawAction: 'buy',
            finalAction: 'buy',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'high',
            horizonDays: 30,
            thesis: 'Secret thesis 8362517',
            catalysts: ['Catalyst 8362517'],
            risks: ['Risk 8362517'],
            invalidationCondition: 'Invalidation 8362517',
            entryPriceScaled: 8362517,
            targetPriceScaled: 8362517,
            stopLossPriceScaled: 8362517
          }
        ],
        disclaimer: 'Reference only'
      },
      warnings: [],
      provider: 'agy',
      modelLabel: 'local',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'full_amounts',
      includeAmounts: true,
      asOfDate: '2026-12-01',
      rawResponseText: 'RAW_CANARY_8362517',
      promptHash: 'h-mcp-1',
      contextPackSummary: null
    })

    const mockOhlcv: OhlcvServiceReadLike = {
      getOhlcvWithIndicators: ({ symbol, market, adjMode }): OhlcvWithIndicatorsResult => ({
        symbol,
        market,
        currency: 'CNY',
        adjMode: adjMode ?? 'qfq',
        bars: [],
        series: [
          {
            barDate: '2026-12-10',
            open: 8362.517,
            high: 8362.517,
            low: 8362.517,
            close: 8362.517,
            volume: 8362517,
            ma5: 8362.517,
            ma10: 8362.517,
            ma20: 8362.517,
            ma60: 8362.517,
            rsi14: 54.2,
            macdDif: 0.05,
            macdDea: 0.03,
            macdHist: 0.04,
            bollUpper: 8362.517,
            bollMid: 8362.517,
            bollLower: 8362.517,
            atr14: 8362.517
          }
        ],
        lastSyncedAt: '2026-12-10T08:00:00.000Z',
        source: 'eastmoney',
        snapshot: {
          symbol,
          market,
          adjMode: adjMode ?? 'qfq',
          barCount: 120,
          asOfDate: '2026-12-10',
          latestClose: 8362.517,
          ma5: 8362.517,
          ma10: 8362.517,
          ma20: 8362.517,
          ma60: 8362.517,
          maAlignment: 'bullish_aligned',
          biasMa5Pct: 1.15,
          biasMa20Pct: 2.8,
          overextendedAboveMa5: false,
          rsi14: 54.2,
          rsiZone: 'neutral',
          macdDif: 0.05,
          macdDea: 0.03,
          macdHist: 0.04,
          macdCross: 'golden_cross',
          bollUpper: 8362.517,
          bollMid: 8362.517,
          bollLower: 8362.517,
          bollPositionPct: 60.0,
          atr14: 8362.517,
          atrPct: 1.6,
          volumeRatio5d: 1.25,
          volumeRatio20d: 1.1,
          support60d: 8362.517,
          resistance60d: 8362.517,
          high180d: 8362.517,
          low180d: 8362.517,
          drawdownFrom180dHighPct: -4.5,
          buyZoneSignal: 'breakout_watch'
        }
      }),
      getMarketRegimeSnapshot: (): MarketRegimeSnapshot => ({
        asOfDate: '2026-12-10',
        regime: 'risk_on',
        advancingCount: 3,
        decliningCount: 1,
        totalIndices: 4,
        breadthPct: 75,
        indices: [
          {
            code: 'CSI300',
            name: 'CSI 300',
            symbol: '000300',
            market: 'CN_A',
            currency: 'CNY',
            asOfDate: '2026-12-10',
            latestClose: 8362.517,
            return5dPct: 1.4,
            return20dPct: 4.2,
            rsi14: 58.5,
            aboveMa20: true,
            aboveMa60: true,
            trend: 'uptrend'
          }
        ]
      }),
      getStatus: (): MarketCacheStatus => ({
        healthy: true,
        schemaVersion: 1,
        symbolCount: 2,
        totalBars: 240,
        calendarDaysCount: 120,
        cacheSizeBytes: 65536,
        walSizeBytes: 4096,
        latestSyncedAt: '2026-12-10T08:00:00.000Z',
        rebuiltAt: null,
        symbols: [
          {
            market: 'CN_ETF',
            symbol: 'SECRET_8362517',
            adjMode: 'qfq',
            lastBarDate: '2026-12-10',
            barCount: 120,
            lastSyncedAt: '2026-12-10T08:00:00.000Z',
            source: 'eastmoney',
            lastError: 'C:\\Users\\secret_8362517\\cache.db'
          }
        ]
      })
    }

    const mockDiagnostics: DiagnosticsServiceReadLike = {
      getDataCapabilityOverview: (): DataCapabilityOverview => ({
        generatedAt: '2026-12-10T08:00:00.000Z',
        baseCurrency: 'CNY',
        proxyMode: 'system',
        markets: [
          {
            market: 'CN_ETF',
            label: 'A-Share ETF C:\\Users\\8362517\\secret',
            primarySource: 'eastmoney_push2',
            fallbackSources: ['tencent_qt'],
            trackedAssetCount: 1,
            watchlistCount: 0,
            freshCount: 1,
            staleCount: 0,
            missingCount: 0,
            lastSuccessAt: '2026-12-10T07:00:00.000Z',
            lastSourceUsed: 'eastmoney_push2',
            lastFallbackReason: 'Bearer token_8362517',
            status: 'ok'
          }
        ],
        fxPairs: [
          {
            pair: 'USD/CNY',
            source: 'ecb',
            rateMicros: 8362517,
            quoteAt: '2026-12-10T07:00:00.000Z',
            isManual: false,
            isStale: false,
            status: 'ok'
          }
        ],
        intelSummary: {
          totalFeeds: 5,
          enabledFeeds: 5,
          healthyFeeds: 5,
          pausedFeeds: 0,
          failingFeeds: 0,
          lastSuccessAt: '2026-12-10T07:00:00.000Z'
        },
        agentSummary: {
          defaultProvider: 'agy',
          privacyMode: 'privacy_ratio_only',
          availableCliCount: 1,
          detectedProviders: [
            {
              provider: 'agy',
              displayName: 'AGY',
              available: true,
              executablePath: 'C:\\Users\\8362517\\bin\\agy.exe',
              versionText: '1.0.0',
              supportsJsonSchema: true,
              reason: null
            }
          ]
        },
        mcpSummary: {
          enabled: true,
          running: false,
          accessMode: 'privacy_ratio_only',
          toolCount: 15,
          bridgeAvailable: false
        },
        dbSummary: {
          state: 'healthy',
          profile: 'real',
          schemaVersion: 9,
          tableCount: 44,
          dbSizeBytes: 102400,
          walSizeBytes: 0
        }
      })
    }

    const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.securityDir))
    await lockStore.setupPin('135790')
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => ({ url: 'file:///app/index.html' }),
      isPackaged: true
    })

    let slowHook: (() => Promise<void>) | null = null
    let wireOptional = true
    const mcp = new McpService({
      securityDir: paths.securityDir,
      appVersion: '0.11.0',
      guard,
      withAuthorizedRepos: async (fn) => {
        if (slowHook) await slowHook()
        const access: McpReposAccess = {
          portfolio: repos.portfolio,
          obligations: repos.obligations,
          settingsAlerts: repos.settingsAlerts,
          ...(wireOptional
            ? {
                dossier: repos.dossier,
                ohlcvService: mockOhlcv,
                diagnosticsService: mockDiagnostics
              }
            : {})
        }
        return fn(access)
      }
    })
    activeMcps.push(mcp)

    await mcp.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })

    // 1. Locked refusal on all 6 new tools
    const toolArgsMap: Record<(typeof newTools)[number], Record<string, unknown>> = {
      get_instrument_dossier: { symbol: '510300', market: 'CN_ETF' as Market },
      get_ohlcv_indicators: { symbol: '510300', market: 'CN_ETF' as Market, adjMode: 'qfq' },
      get_signal_evaluation_stats: { strategyLens: 'rebalance_value' },
      get_research_memory: { symbol: '510300', market: 'CN_ETF' as Market },
      get_market_regime_snapshot: {},
      get_data_diagnostics: {}
    }

    expect(guard.isLocked()).toBe(true)
    for (const tool of newTools) {
      expect(
        await mcp.handleReadOnlyToolCall(tool, toolArgsMap[tool], { callerAuthOk: true })
      ).toMatchObject({ ok: false, error: 'LOCKED_OR_REVOKED' })
    }

    // 2. Unlock and verify privacy_ratio_only leaks ZERO canary '8362517' / '8362.517' / monetary keys across all 6 new tools
    expect((await guard.unlock('135790')).ok).toBe(true)
    for (const tool of newTools) {
      const res = await mcp.handleReadOnlyToolCall(tool, toolArgsMap[tool], { callerAuthOk: true })
      expect(res.ok).toBe(true)
      const json = JSON.stringify(res)
      expect(json).not.toContain('8362517')
      expect(json).not.toContain('8362.517')
      expect(json).not.toMatch(/Minor"|Scaled"|Micros"/)
      expect(json).not.toContain('C:\\Users')
      expect(json).not.toContain('Bearer ')
    }

    // Spot-check structured contents in privacy_ratio_only
    const privIndicators = await mcp.handleReadOnlyToolCall(
      'get_ohlcv_indicators',
      { symbol: '510300', market: 'CN_ETF' },
      { callerAuthOk: true }
    )
    expect(privIndicators.ok).toBe(true)
    if (privIndicators.ok) {
      expect((privIndicators.data.indicators as Record<string, unknown>).buyZoneSignal).toBe(
        'breakout_watch'
      )
      expect((privIndicators.data.indicators as Record<string, unknown>).latestClose).toBeUndefined()
    }

    const privMemory = await mcp.handleReadOnlyToolCall(
      'get_research_memory',
      { symbol: '510300' },
      { callerAuthOk: true }
    )
    expect(privMemory.ok).toBe(true)
    if (privMemory.ok) {
      const entries = privMemory.data.entries as Array<Record<string, unknown>>
      expect(entries).toHaveLength(1)
      expect(entries[0].action).toBe('buy')
      expect(entries[0].thesisSummary).toBeUndefined()
      expect(entries[0].invalidationCondition).toBeUndefined()
    }

    const privStats = await mcp.handleReadOnlyToolCall(
      'get_signal_evaluation_stats',
      {},
      { callerAuthOk: true }
    )
    expect(privStats.ok).toBe(true)
    if (privStats.ok) {
      const stats = privStats.data.stats as {
        byHorizon: Record<string, { sampleSufficient: boolean }>
      }
      expect(stats.byHorizon['60d'].sampleSufficient).toBe(false)
    }

    const privDiag = await mcp.handleReadOnlyToolCall('get_data_diagnostics', {}, { callerAuthOk: true })
    expect(privDiag.ok).toBe(true)
    if (privDiag.ok) {
      expect((privDiag.data.marketCache as Record<string, unknown>).totalBars).toBe(240)
      expect((privDiag.data.marketCache as Record<string, unknown>).symbols).toBeUndefined()
    }

    // 3. Full amounts mode exposes detailed research memory & snapshot while diagnostics still never leaks local paths
    await mcp.updateSettings({ accessMode: 'full_amounts' })
    const fullMemory = await mcp.handleReadOnlyToolCall(
      'get_research_memory',
      { symbol: '510300' },
      { callerAuthOk: true }
    )
    expect(fullMemory.ok).toBe(true)
    if (fullMemory.ok) {
      const entries = fullMemory.data.entries as Array<Record<string, unknown>>
      expect(entries[0].thesisSummary).toBe('Secret thesis 8362517')
    }

    const fullDiag = await mcp.handleReadOnlyToolCall('get_data_diagnostics', {}, { callerAuthOk: true })
    expect(fullDiag.ok).toBe(true)
    expect(JSON.stringify(fullDiag)).not.toContain('C:\\Users')
    expect(JSON.stringify(fullDiag)).not.toContain('Bearer ')

    // 4. Mid-flight revocation suppresses response cleanly
    slowHook = async () => {
      mcp.revokeAllInFlight('midflight_test')
    }
    const revokedRes = await mcp.handleReadOnlyToolCall(
      'get_market_regime_snapshot',
      {},
      { callerAuthOk: true }
    )
    slowHook = null
    expect(revokedRes).toMatchObject({ ok: false, error: 'LOCKED_OR_REVOKED' })

    // 5. Graceful degradation when optional services (dossier / ohlcvService / diagnosticsService) are omitted
    wireOptional = false
    for (const tool of [
      'get_instrument_dossier',
      'get_ohlcv_indicators',
      'get_market_regime_snapshot',
      'get_data_diagnostics'
    ] as const) {
      const degraded = await mcp.handleReadOnlyToolCall(tool, toolArgsMap[tool], {
        callerAuthOk: true
      })
      expect(degraded.ok).toBe(true)
      if (degraded.ok) {
        expect(degraded.data.available).toBe(false)
      }
    }

    // 6. HTTP JSON-RPC tools/list exposes all 15 read-only tools with object inputSchema
    const http = await import('node:http')
    await mcp.updateSettings({
      enabled: true,
      httpEnabled: true,
      httpPort: 0,
      accessMode: 'privacy_ratio_only'
    })
    const { token } = mcp.rotateToken()
    const port = mcp.getBoundHttpPort()!
    const rpcBody = await new Promise<string>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/mcp',
          method: 'POST',
          headers: {
            Host: `127.0.0.1:${port}`,
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          }
        },
        (res) => {
          let buf = ''
          res.on('data', (c) => {
            buf += c.toString()
          })
          res.on('end', () => resolve(buf))
        }
      )
      req.on('error', reject)
      req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))
    })
    const parsedRpc = JSON.parse(rpcBody) as {
      result?: { tools?: Array<{ name: string; inputSchema?: { type?: string } }> }
    }
    expect(parsedRpc.result?.tools).toHaveLength(46)
    for (const toolDef of parsedRpc.result?.tools ?? []) {
      expect(toolDef.inputSchema?.type).toBe('object')
    }
  })
})
