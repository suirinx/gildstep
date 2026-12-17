// Pure Custom Declarative Strategy Historical + Rolling Walk-Forward Backtest Engine.
// Extracted from quantLab.ts for modular maintainability (zero behavior change).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { getAppLocale } from '../i18n/locale'
import type { AppLocale } from '../i18n/types'
import type {
  FundamentalsSnapshotRecord,
  Market,
  OhlcvBarRecord
} from '../types/domain'
import { detectSplitLikeDailyJumps } from './splitJumpDetector'
import {
  evaluateCustomStrategyBarSignals,
  getReferencedNonBarMetrics,
  type CustomStrategyDefinition,
  type CustomStrategySimulationMode,
  type PointInTimeFundamentalRecord
} from './strategyRegistry'
import {
  TRADING_DAYS_PER_YEAR,
  clamp,
  clampInt,
  formatBpsPct,
  normalizeCleanBars,
  normalizeZero,
  roundTo
} from './quantLabShared'
import {
  alignBenchmarkNavs,
  computeNavSliceMaxDrawdownBps,
  computeNavSliceSharpe
} from './quantLabBacktest'

// ---------------------------------------------------------------------------
// 4. v1.7.0: Custom Declarative Strategy Historical + 70/30 Walk-Forward Backtest Engine
// Strictly causal bar-by-bar simulation (zero lookahead), stop-loss / take-profit / rule-exit,
// commission & slippage friction, and bilingual walk-forward overfit diagnostics.
// ---------------------------------------------------------------------------

export type CustomStrategyBacktestExecutionMode = 'next_open' | 'same_close'

export type CustomStrategyBacktestExitReason =
  | 'strategy_exit'
  | 'stop_loss'
  | 'take_profit'
  | 'end_of_window'

export type CustomStrategyOverfitRisk =
  | 'low'
  | 'moderate'
  | 'high'
  | 'insufficient_sample'

export type CustomStrategyBacktestBlockedReason = 'missing_point_in_time_fundamentals'

export type CustomStrategyBacktestComputeMode = 'worker' | 'inline'

export type CustomStrategyWalkForwardValidationKind =
  | 'holdout_70_30'
  | 'holdout_70_30_plus_rolling'

export interface CustomStrategyWalkForwardRollingWindow {
  foldIndex: number
  trainStartDate: string
  trainEndDate: string
  testStartDate: string
  testEndDate: string
  inSampleReturnBps: number
  outOfSampleReturnBps: number
  outOfSampleMaxDrawdownBps: number
  outOfSampleTradesCount: number
}

export interface CustomStrategyWorkerExecutionInfo {
  executionMode: CustomStrategyBacktestComputeMode
  fallbackUsed?: boolean
}

export interface CustomStrategyBacktestInput {
  strategy: CustomStrategyDefinition
  symbol: string
  market: Market
  bars: readonly OhlcvBarRecord[]
  benchmarkBars?: readonly OhlcvBarRecord[] | null
  fundamentals?: FundamentalsSnapshotRecord | null
  /** Point-in-time historical fundamental records (`availableAt <= barDate` strictly enforced in `historical_strict`) */
  pointInTimeFundamentals?: readonly PointInTimeFundamentalRecord[] | null
  /** Default `'historical_strict'` blocks lookahead pollution; `'static_fundamental_scenario'` opts into hypothetical static projection */
  simulationMode?: CustomStrategySimulationMode
  currentWeightBps?: number | null
  targetWeightBps?: number | null
  /** Initial capital in minor units (default: 100_000_00 = 100,000.00) */
  initialCapitalMinor?: number
  /** One-way commission in basis points (default: 5) */
  commissionBps?: number
  /** One-way slippage in basis points (default: 5) */
  slippageBps?: number
  /** Optional positive stop-loss percentage (e.g. 8 = -8% from entry fill) */
  stopLossPct?: number | null
  /** Optional positive take-profit percentage (e.g. 15 = +15% from entry fill) */
  takeProfitPct?: number | null
  /** Position allocation percentage of equity per trade, 1..100 (default: 100) */
  positionSizePct?: number
  /** Order execution timing; default 'next_open' strictly avoids same-bar lookahead */
  executionMode?: CustomStrategyBacktestExecutionMode
  locale?: AppLocale
  nowIso?: string
}

export interface CustomStrategyBacktestEquityPoint {
  date: string
  strategyNav: number
  benchmarkNav: number
  inPosition: boolean
}

export interface CustomStrategyBacktestTrade {
  entryDate: string
  exitDate: string
  entryPrice: number
  exitPrice: number
  returnBps: number
  holdingDays: number
  exitReason: CustomStrategyBacktestExitReason
}

export interface CustomStrategyBacktestSummary {
  totalReturnBps: number
  cagrBps: number
  maxDrawdownBps: number
  sharpeRatio: number | null
  winRatePct: number
  profitFactor: number | null
  tradesCount: number
  avgHoldingDays: number
  benchmarkReturnBps: number
  excessReturnBps: number
  exposurePct: number
  finalEquityMinor: number
  totalCostBps: number
}

export interface CustomStrategyWalkForwardSegment {
  startDate: string | null
  endDate: string | null
  barCount: number
  returnBps: number
  maxDrawdownBps: number
  sharpeRatio: number | null
  winRatePct: number
  tradesCount: number
}

export interface CustomStrategyWalkForwardReport {
  splitDate: string | null
  inSampleRatio: number
  inSample: CustomStrategyWalkForwardSegment
  outOfSample: CustomStrategyWalkForwardSegment
  degradationRatio: number | null
  overfitRisk: CustomStrategyOverfitRisk
  verdict: string
  validationKind?: CustomStrategyWalkForwardValidationKind
  rollingWindows?: CustomStrategyWalkForwardRollingWindow[]
}

export interface CustomStrategyBacktestResult {
  strategyId: string
  strategyName: string
  symbol: string
  market: Market
  executionMode: CustomStrategyBacktestExecutionMode
  simulationMode?: CustomStrategySimulationMode
  isStaticScenarioSimulation?: boolean
  blockedReason?: CustomStrategyBacktestBlockedReason | null
  computeExecutionMode?: CustomStrategyBacktestComputeMode
  workerExecution?: CustomStrategyWorkerExecutionInfo
  initialCapitalMinor: number
  commissionBps: number
  slippageBps: number
  positionSizePct: number
  stopLossPct: number | null
  takeProfitPct: number | null
  startDate: string | null
  endDate: string | null
  barCount: number
  insufficientData: boolean
  insufficientDataReason: string | null
  equityCurve: CustomStrategyBacktestEquityPoint[]
  summary: CustomStrategyBacktestSummary
  trades: CustomStrategyBacktestTrade[]
  walkForward: CustomStrategyWalkForwardReport
  warnings: string[]
  disclaimer: string
  computedAt: string
}

const MIN_CUSTOM_BACKTEST_BARS = 30
const CUSTOM_WALK_FORWARD_MIN_BARS = 60
const CUSTOM_ROLLING_WALK_FORWARD_MIN_BARS = 120
const DEFAULT_CUSTOM_INITIAL_CAPITAL_MINOR = 100_000_00
const CUSTOM_BACKTEST_EPS = 1e-9

interface InternalCustomBacktestTrade extends CustomStrategyBacktestTrade {
  entryIdx: number
  exitIdx: number
  netPnlMajor: number
  allocatedCapitalMajor: number
}

function makeEmptyWalkForwardSegment(): CustomStrategyWalkForwardSegment {
  return {
    startDate: null,
    endDate: null,
    barCount: 0,
    returnBps: 0,
    maxDrawdownBps: 0,
    sharpeRatio: null,
    winRatePct: 0,
    tradesCount: 0
  }
}

function buildWalkForwardVerdict(params: {
  overfitRisk: CustomStrategyOverfitRisk
  inSample: CustomStrategyWalkForwardSegment
  outOfSample: CustomStrategyWalkForwardSegment
  locale: AppLocale
}): string {
  const { overfitRisk, inSample, outOfSample, locale } = params
  const isEn = locale === 'en'
  const isRetStr = formatBpsPct(inSample.returnBps)
  const oosRetStr = formatBpsPct(outOfSample.returnBps)
  const oosDdStr = formatBpsPct(outOfSample.maxDrawdownBps)
  const oosSharpeStr =
    outOfSample.sharpeRatio !== null ? outOfSample.sharpeRatio.toFixed(2) : 'N/A'

  switch (overfitRisk) {
    case 'low':
      return isEn
        ? `Low overfit risk: out-of-sample return (${oosRetStr}, Sharpe ${oosSharpeStr}) held up consistently versus in-sample (${isRetStr}).`
        : `过拟合风险较低：样本外收益（${oosRetStr}，夏普 ${oosSharpeStr}）与样本内表现（${isRetStr}）保持较好一致性。`
    case 'moderate':
      return isEn
        ? `Moderate overfit risk: out-of-sample return (${oosRetStr}) softened relative to in-sample (${isRetStr}); review parameter stability before relying on this rule.`
        : `过拟合风险中等：样本外收益（${oosRetStr}）较样本内（${isRetStr}）有所衰减，建议进一步检验参数稳健性。`
    case 'high':
      return isEn
        ? `High overfit risk: in-sample performance (${isRetStr}) failed to persist out-of-sample (${oosRetStr}, max drawdown ${oosDdStr}); avoid curve-fitting to historical noise.`
        : `过拟合风险较高：样本内表现（${isRetStr}）未能在样本外延续（${oosRetStr}，最大回撤 ${oosDdStr}），请警惕历史噪音过拟合。`
    case 'insufficient_sample':
    default:
      return isEn
        ? `Insufficient sample for 70/30 walk-forward validation (requires at least ${CUSTOM_WALK_FORWARD_MIN_BARS} confirmed bars with active trades in both in-sample and out-of-sample windows).`
        : `样本量不足，暂无法完成 70/30 样本外走步检验（需至少 ${CUSTOM_WALK_FORWARD_MIN_BARS} 根已确认 K 线且样本内与样本外均有有效交易）。`
  }
}

function buildRollingWalkForwardWindows(params: {
  dates: readonly string[]
  rawNavs100: readonly number[]
  trades: readonly InternalCustomBacktestTrade[]
}): CustomStrategyWalkForwardRollingWindow[] {
  const { dates, rawNavs100, trades } = params
  const n = Math.min(dates.length, rawNavs100.length)
  if (n < CUSTOM_ROLLING_WALK_FORWARD_MIN_BARS) {
    return []
  }

  // 3 expanding-window chronological folds:
  // Fold 1: train 0..40%, test 40%..60%
  // Fold 2: train 0..60%, test 60%..80%
  // Fold 3: train 0..80%, test 80%..100%
  const b1 = clampInt(Math.floor(n * 0.4), 2, n - 3)
  const b2 = clampInt(Math.floor(n * 0.6), b1 + 1, n - 2)
  const b3 = clampInt(Math.floor(n * 0.8), b2 + 1, n - 1)

  const foldRanges: Array<{ foldIndex: number; testStartIdx: number; testEndIdx: number }> = [
    { foldIndex: 1, testStartIdx: b1, testEndIdx: b2 - 1 },
    { foldIndex: 2, testStartIdx: b2, testEndIdx: b3 - 1 },
    { foldIndex: 3, testStartIdx: b3, testEndIdx: n - 1 }
  ]

  const windows: CustomStrategyWalkForwardRollingWindow[] = []
  for (const fold of foldRanges) {
    const trainEndIdx = fold.testStartIdx - 1
    if (trainEndIdx < 1 || fold.testStartIdx > fold.testEndIdx) continue

    const trainStartNav = rawNavs100[0]
    const trainEndNav = rawNavs100[trainEndIdx]
    const inSampleReturnBps =
      trainStartNav > 0
        ? normalizeZero(Math.round((trainEndNav / trainStartNav - 1) * 10_000))
        : 0

    // Anchor OOS strictly at trainEndIdx (pre-OOS close) so testStartIdx bar's return belongs to OOS
    const oosSlice = rawNavs100.slice(trainEndIdx, fold.testEndIdx + 1)
    const outOfSampleReturnBps =
      oosSlice[0] > 0
        ? normalizeZero(Math.round((oosSlice[oosSlice.length - 1] / oosSlice[0] - 1) * 10_000))
        : 0
    const outOfSampleMaxDrawdownBps = computeNavSliceMaxDrawdownBps(oosSlice)

    let outOfSampleTradesCount = 0
    for (const tr of trades) {
      if (tr.exitIdx >= fold.testStartIdx && tr.entryIdx <= fold.testEndIdx) {
        outOfSampleTradesCount += 1
      }
    }

    windows.push({
      foldIndex: fold.foldIndex,
      trainStartDate: dates[0],
      trainEndDate: dates[trainEndIdx],
      testStartDate: dates[fold.testStartIdx],
      testEndDate: dates[fold.testEndIdx],
      inSampleReturnBps,
      outOfSampleReturnBps,
      outOfSampleMaxDrawdownBps,
      outOfSampleTradesCount
    })
  }

  return windows
}

function buildCustomWalkForwardReport(params: {
  dates: readonly string[]
  closes: readonly number[]
  rawNavs100: readonly number[]
  trades: readonly InternalCustomBacktestTrade[]
  locale: AppLocale
}): CustomStrategyWalkForwardReport {
  const { dates, closes, rawNavs100, trades, locale } = params
  const n = Math.min(dates.length, rawNavs100.length)
  if (n < 2) {
    const empty = makeEmptyWalkForwardSegment()
    return {
      splitDate: null,
      inSampleRatio: 0.7,
      inSample: empty,
      outOfSample: empty,
      degradationRatio: null,
      overfitRisk: 'insufficient_sample',
      verdict: buildWalkForwardVerdict({
        overfitRisk: 'insufficient_sample',
        inSample: empty,
        outOfSample: empty,
        locale
      }),
      validationKind: 'holdout_70_30',
      rollingWindows: []
    }
  }

  const splitIdx = clampInt(Math.floor(n * 0.7), 1, n - 1)
  const splitDate = dates[splitIdx]

  // Strictly separate in-sample [0..splitIdx-1] from out-of-sample [splitIdx..n-1]
  // OOS is anchored at rawNavs100[splitIdx - 1] (last IS close) so bar splitIdx's return belongs strictly to OOS.
  const isNavs = rawNavs100.slice(0, splitIdx)
  const oosNavs = rawNavs100.slice(splitIdx - 1)

  const isReturnBps =
    isNavs[0] > 0
      ? normalizeZero(Math.round((isNavs[isNavs.length - 1] / isNavs[0] - 1) * 10_000))
      : 0
  const oosReturnBps =
    oosNavs[0] > 0
      ? normalizeZero(Math.round((oosNavs[oosNavs.length - 1] / oosNavs[0] - 1) * 10_000))
      : 0

  const isMaxDrawdownBps = computeNavSliceMaxDrawdownBps(isNavs)
  const oosMaxDrawdownBps = computeNavSliceMaxDrawdownBps(oosNavs)
  const isSharpe = computeNavSliceSharpe(isNavs)
  const oosSharpe = computeNavSliceSharpe(oosNavs)

  const isTradeReturnsBps: number[] = []
  const oosTradeReturnsBps: number[] = []

  for (const tr of trades) {
    if (tr.exitIdx < splitIdx) {
      isTradeReturnsBps.push(tr.returnBps)
    } else if (tr.entryIdx >= splitIdx) {
      oosTradeReturnsBps.push(tr.returnBps)
    } else {
      // Trade spanned the 70/30 boundary: mark-to-market causally at last IS bar close (splitIdx - 1)
      const boundaryClose = closes[splitIdx - 1]
      const isLegBps =
        tr.entryPrice > CUSTOM_BACKTEST_EPS && boundaryClose > CUSTOM_BACKTEST_EPS
          ? normalizeZero(Math.round((boundaryClose / tr.entryPrice - 1) * 10_000))
          : 0
      const oosLegBps =
        boundaryClose > CUSTOM_BACKTEST_EPS && tr.exitPrice > CUSTOM_BACKTEST_EPS
          ? normalizeZero(Math.round((tr.exitPrice / boundaryClose - 1) * 10_000))
          : 0
      isTradeReturnsBps.push(isLegBps)
      oosTradeReturnsBps.push(oosLegBps)
    }
  }

  const isWins = isTradeReturnsBps.filter((r) => r > 0).length
  const oosWins = oosTradeReturnsBps.filter((r) => r > 0).length

  const inSample: CustomStrategyWalkForwardSegment = {
    startDate: dates[0],
    endDate: dates[splitIdx - 1],
    barCount: splitIdx,
    returnBps: isReturnBps,
    maxDrawdownBps: isMaxDrawdownBps,
    sharpeRatio: isSharpe,
    winRatePct:
      isTradeReturnsBps.length > 0 ? roundTo((isWins / isTradeReturnsBps.length) * 100, 2) : 0,
    tradesCount: isTradeReturnsBps.length
  }

  const outOfSample: CustomStrategyWalkForwardSegment = {
    startDate: splitDate,
    endDate: dates[n - 1],
    barCount: n - splitIdx,
    returnBps: oosReturnBps,
    maxDrawdownBps: oosMaxDrawdownBps,
    sharpeRatio: oosSharpe,
    winRatePct:
      oosTradeReturnsBps.length > 0 ? roundTo((oosWins / oosTradeReturnsBps.length) * 100, 2) : 0,
    tradesCount: oosTradeReturnsBps.length
  }

  // Time-normalized per-bar return retention accounts for the 70% vs 30% window length
  const isPerBar = inSample.barCount > 0 ? inSample.returnBps / inSample.barCount : 0
  const oosPerBar = outOfSample.barCount > 0 ? outOfSample.returnBps / outOfSample.barCount : 0
  const degradationRatio = isPerBar > 1e-6 ? roundTo(oosPerBar / isPerBar, 2) : null

  let overfitRisk: CustomStrategyOverfitRisk
  if (
    n < CUSTOM_WALK_FORWARD_MIN_BARS ||
    inSample.tradesCount === 0 ||
    outOfSample.tradesCount === 0
  ) {
    overfitRisk = 'insufficient_sample'
  } else if (
    (inSample.returnBps >= 300 &&
      (outOfSample.returnBps <= -300 || (degradationRatio !== null && degradationRatio < 0.2))) ||
    (outOfSample.returnBps <= -800 && outOfSample.returnBps < inSample.returnBps - 800) ||
    (isSharpe !== null && isSharpe >= 1.0 && oosSharpe !== null && oosSharpe <= -0.25) ||
    (outOfSample.maxDrawdownBps <= -1200 &&
      Math.abs(outOfSample.maxDrawdownBps) > Math.max(800, Math.abs(inSample.maxDrawdownBps) * 2.0))
  ) {
    overfitRisk = 'high'
  } else if (
    outOfSample.returnBps > 0 &&
    outOfSample.maxDrawdownBps > -2000 &&
    (degradationRatio === null
      ? oosSharpe !== null && oosSharpe >= 0.5
      : degradationRatio >= 0.5 && (oosSharpe === null || oosSharpe >= 0.5)) &&
    !(isSharpe !== null && isSharpe >= 1.5 && oosSharpe !== null && oosSharpe < 0.25)
  ) {
    overfitRisk = 'low'
  } else {
    overfitRisk = 'moderate'
  }

  const rollingWindows = buildRollingWalkForwardWindows({ dates, rawNavs100, trades })
  const validationKind: CustomStrategyWalkForwardValidationKind =
    rollingWindows.length > 0 ? 'holdout_70_30_plus_rolling' : 'holdout_70_30'

  return {
    splitDate,
    inSampleRatio: 0.7,
    inSample,
    outOfSample,
    degradationRatio,
    overfitRisk,
    verdict: buildWalkForwardVerdict({ overfitRisk, inSample, outOfSample, locale }),
    validationKind,
    rollingWindows
  }
}

function buildNormalizedBenchmarkNav100(
  dates: readonly string[],
  closes: readonly number[],
  benchmarkBars: readonly OhlcvBarRecord[] | null | undefined
): number[] {
  const n = dates.length
  if (n === 0) return []

  if (benchmarkBars && benchmarkBars.length >= 2) {
    const cleanBench = normalizeCleanBars(benchmarkBars)
    if (cleanBench.length >= 2) {
      const aligned = alignBenchmarkNavs(dates, cleanBench)
      const hasValid = aligned.some((v) => v !== null && Number.isFinite(v) && v > 0)
      if (hasValid) {
        let lastVal = 100
        return aligned.map((v) => {
          if (v !== null && Number.isFinite(v) && v > 0) {
            lastVal = v * 100
          }
          return lastVal
        })
      }
    }
  }

  const baseClose = closes[0] > CUSTOM_BACKTEST_EPS ? closes[0] : 1
  return closes.map((c) => (c > CUSTOM_BACKTEST_EPS ? (c / baseClose) * 100 : 100))
}

/**
 * Runs a strictly causal bar-by-bar historical + 70/30 walk-forward backtest for any
 * custom declarative strategy (or built-in strategy resolved via `resolveBacktestableDeclarativeStrategy`).
 *
 * Guarantees:
 * - Zero lookahead: indicators and signals at bar `t` use strictly data `<= t`, and default
 *   `executionMode: 'next_open'` executes bar `t` signals on bar `t + 1` open.
 * - Conservative intraday risk priority: stop-loss is evaluated before take-profit on the same bar.
 * - Rejects insufficient history (`< 30` confirmed bars or `< strategy.minBars`) gracefully
 *   with `insufficientData: true` and zero `NaN` values.
 */
export function runCustomStrategyBacktestPure(
  input: CustomStrategyBacktestInput
): CustomStrategyBacktestResult {
  const locale: AppLocale = input.locale ?? getAppLocale()
  const isEn = locale === 'en'
  const computedAt = input.nowIso ?? new Date().toISOString()

  const strategy = input.strategy
  const strategyName = isEn ? strategy.nameEn : strategy.nameZh
  const executionMode: CustomStrategyBacktestExecutionMode =
    input.executionMode === 'same_close' ? 'same_close' : 'next_open'
  const simulationMode: CustomStrategySimulationMode =
    input.simulationMode === 'static_fundamental_scenario'
      ? 'static_fundamental_scenario'
      : 'historical_strict'
  const isStaticScenarioSimulation = simulationMode === 'static_fundamental_scenario'

  const initialCapitalMinor =
    typeof input.initialCapitalMinor === 'number' &&
    Number.isFinite(input.initialCapitalMinor) &&
    input.initialCapitalMinor > 0
      ? Math.round(input.initialCapitalMinor)
      : DEFAULT_CUSTOM_INITIAL_CAPITAL_MINOR
  const initialCapital = initialCapitalMinor / 100

  const commissionBps = clamp(input.commissionBps ?? 5, 0, 500)
  const slippageBps = clamp(input.slippageBps ?? 5, 0, 500)
  const commissionRate = commissionBps / 10_000
  const slippageRate = slippageBps / 10_000

  const positionSizePct = clamp(input.positionSizePct ?? 100, 1, 100)
  const allocFraction = positionSizePct / 100

  const stopLossPct =
    typeof input.stopLossPct === 'number' &&
    Number.isFinite(input.stopLossPct) &&
    input.stopLossPct > 0
      ? clamp(input.stopLossPct, 0.1, 99.9)
      : null
  const takeProfitPct =
    typeof input.takeProfitPct === 'number' &&
    Number.isFinite(input.takeProfitPct) &&
    input.takeProfitPct > 0
      ? clamp(input.takeProfitPct, 0.1, 10_000)
      : null

  const signals = evaluateCustomStrategyBarSignals(strategy, input.bars, {
    fundamentals: input.fundamentals,
    pointInTimeFundamentals: input.pointInTimeFundamentals,
    simulationMode,
    currentWeightBps: input.currentWeightBps,
    targetWeightBps: input.targetWeightBps
  })

  const { dates, indicators, entrySignals, exitSignals, confirmedBarCount } = signals
  const strategyMinBars =
    typeof strategy.minBars === 'number' && Number.isFinite(strategy.minBars) && strategy.minBars > 0
      ? Math.trunc(strategy.minBars)
      : 0
  const requiredBars = Math.max(MIN_CUSTOM_BACKTEST_BARS, strategyMinBars)

  const baseDisclaimer = isEn
    ? 'Historical custom strategy backtest is for deterministic rule research and walk-forward robustness testing only; past performance does not guarantee future results and is not investment advice.'
    : '自定义策略历史回测仅用于确定性规则检验与样本外走步稳健性研究，历史表现不代表未来收益，亦不构成任何投资建议。'
  const disclaimer = isStaticScenarioSimulation
    ? isEn
      ? `STATIC SCENARIO SIMULATION DISCLAIMER: Current fundamentals or portfolio weights are projected statically across historical bars (non-point-in-time); treat strictly as a hypothetical scenario, not formal lookahead-free historical validation. ${baseDisclaimer}`
      : `静态情景模拟免责声明：当前基本面快照或持仓权重被静态投射至历史 K 线（非时点历史序列），结果仅作假设性情景参考，绝非无未来函数的正式历史验证。${baseDisclaimer}`
    : baseDisclaimer

  const warnings: string[] = []
  if (isStaticScenarioSimulation) {
    warnings.push(
      isEn
        ? 'Static fundamental scenario simulation enabled: current fundamental snapshot and/or live portfolio weights are projected across historical bars. Results are hypothetical scenario estimates and NOT formal lookahead-free historical validation.'
        : '已启用静态基本面情景模拟模式：当前基本面快照或实时持仓权重被静态投射至历史 K 线，结果仅为假设性情景推演，不构成无未来函数的正式历史验证。'
    )
  }
  if (signals.provisionalFilteredCount > 0) {
    warnings.push(
      isEn
        ? `Excluded ${signals.provisionalFilteredCount} provisional intraday bar(s) prior to signal evaluation.`
        : `已在信号计算前剔除 ${signals.provisionalFilteredCount} 根盘中未确认 K 线。`
    )
  }
  if (executionMode === 'same_close') {
    warnings.push(
      isEn
        ? 'Execution mode "same_close" assumes fills at signal-bar close; prefer "next_open" for conservative execution realism.'
        : '当前采用同日收盘成交（same_close）模式，偏乐观假设收盘价瞬时成交；建议优先使用次日开盘（next_open）模式。'
    )
  }

  const makeBlockedOrInsufficientResult = (
    reason: string,
    blockedReason: CustomStrategyBacktestBlockedReason | null
  ): CustomStrategyBacktestResult => {
    const emptySeg = makeEmptyWalkForwardSegment()
    return {
      strategyId: strategy.strategyId,
      strategyName,
      symbol: input.symbol,
      market: input.market,
      executionMode,
      simulationMode,
      isStaticScenarioSimulation,
      blockedReason,
      initialCapitalMinor,
      commissionBps,
      slippageBps,
      positionSizePct,
      stopLossPct,
      takeProfitPct,
      startDate: confirmedBarCount > 0 ? dates[0] : null,
      endDate: confirmedBarCount > 0 ? dates[confirmedBarCount - 1] : null,
      barCount: confirmedBarCount,
      insufficientData: true,
      insufficientDataReason: reason,
      equityCurve: [],
      summary: {
        totalReturnBps: 0,
        cagrBps: 0,
        maxDrawdownBps: 0,
        sharpeRatio: null,
        winRatePct: 0,
        profitFactor: null,
        tradesCount: 0,
        avgHoldingDays: 0,
        benchmarkReturnBps: 0,
        excessReturnBps: 0,
        exposurePct: 0,
        finalEquityMinor: initialCapitalMinor,
        totalCostBps: 0
      },
      trades: [],
      walkForward: {
        splitDate: null,
        inSampleRatio: 0.7,
        inSample: emptySeg,
        outOfSample: emptySeg,
        degradationRatio: null,
        overfitRisk: 'insufficient_sample',
        verdict: buildWalkForwardVerdict({
          overfitRisk: 'insufficient_sample',
          inSample: emptySeg,
          outOfSample: emptySeg,
          locale
        }),
        validationKind: 'holdout_70_30',
        rollingWindows: []
      },
      warnings,
      disclaimer,
      computedAt
    }
  }

  if (confirmedBarCount < requiredBars) {
    const reason = isEn
      ? `Insufficient confirmed history: requires at least ${requiredBars} confirmed OHLCV bars (received ${confirmedBarCount}).`
      : `已确认历史 K 线不足：至少需要 ${requiredBars} 根已确认日线（当前仅 ${confirmedBarCount} 根）。`
    return makeBlockedOrInsufficientResult(reason, null)
  }

  // P0-03 Temporal Integrity Gate:
  // Under default 'historical_strict', refuse formal validation whenever a strategy depends on
  // fundamental or live portfolio-state metrics that lack point-in-time historical coverage.
  if (simulationMode === 'historical_strict') {
    const nonBarDeps = getReferencedNonBarMetrics(strategy)
    const missingPitMetrics = signals.missingPointInTimeMetrics ?? []
    if (nonBarDeps.allNonBarMetrics.length > 0 && missingPitMetrics.length > 0) {
      const listStr = missingPitMetrics.join(', ')
      const pitWarning = isEn
        ? `Point-in-time historical fundamental or portfolio-state data is unavailable for metric(s): ${listStr}. Formal historical validation is blocked to prevent future-data lookahead pollution; supply pointInTimeFundamentals covering the backtest dates or explicitly opt into simulationMode "static_fundamental_scenario".`
        : `缺少以下指标的时点历史基本面或持仓状态序列（${listStr}），无法覆盖回测交易日。为防止未来函数污染，已拒绝正式历史回测；请提供覆盖回测区间的时点历史基本面数据（pointInTimeFundamentals），或显式切换为静态基本面情景模拟模式（static_fundamental_scenario）。`
      warnings.push(pitWarning)
      return makeBlockedOrInsufficientResult(pitWarning, 'missing_point_in_time_fundamentals')
    }
  }

  if (signals.missingMetrics.length > 0) {
    const listStr = signals.missingMetrics.join(', ')
    warnings.push(
      isEn
        ? `Missing verified data for metric(s): ${listStr}; signals requiring them were never fabricated.`
        : `缺少已验证指标数据（${listStr}），涉及这些指标的规则严格降级、绝不臆造信号。`
    )
  }

  const splitJumpCount = detectSplitLikeDailyJumps(
    dates.map((barDate, i) => ({ barDate, close: indicators.closes[i] }))
  ).length
  if (splitJumpCount > 0) {
    warnings.push(
      isEn
        ? `Detected ${splitJumpCount} split-like daily price jump(s); verify QFQ adjustment before relying on backtest metrics.`
        : `检测到 ${splitJumpCount} 处疑似未复权除权跳变，请核验前复权数据后再参考回测指标。`
    )
  }

  const n = confirmedBarCount
  const { opens, highs, lows, closes } = indicators
  const benchNavs100 = buildNormalizedBenchmarkNav100(dates, closes, input.benchmarkBars)

  let cash = initialCapital
  let shares = 0
  let inPosition = false
  let entryIdx = -1
  let entryDate = ''
  let entryPrice = 0
  let entryAllocBudget = 0
  let stopPrice: number | null = null
  let takeProfitPrice: number | null = null
  let pendingAction: 'enter' | 'exit' | null = null
  let totalCostMajor = 0

  const internalTrades: InternalCustomBacktestTrade[] = []
  const equityCurve: CustomStrategyBacktestEquityPoint[] = new Array(n)
  const rawNavs100: number[] = new Array(n)
  let inPositionBars = 0

  const openPosition = (barIdx: number, rawPrice: number): void => {
    if (inPosition || !Number.isFinite(rawPrice) || rawPrice <= CUSTOM_BACKTEST_EPS || cash <= 0) {
      return
    }
    const allocBudget = Math.min(cash, cash * allocFraction)
    if (allocBudget <= CUSTOM_BACKTEST_EPS) return

    const buyCommission = allocBudget * commissionRate
    const execBuyPrice = rawPrice * (1 + slippageRate)
    const netBuyNotional = Math.max(0, allocBudget - buyCommission)
    shares = execBuyPrice > CUSTOM_BACKTEST_EPS ? netBuyNotional / execBuyPrice : 0
    if (shares <= CUSTOM_BACKTEST_EPS) {
      shares = 0
      return
    }

    const entryMidValue = shares * rawPrice
    totalCostMajor += Math.max(0, allocBudget - entryMidValue)
    cash = Math.max(0, cash - allocBudget)
    inPosition = true
    entryIdx = barIdx
    entryDate = dates[barIdx]
    entryPrice = execBuyPrice
    entryAllocBudget = allocBudget
    stopPrice = stopLossPct !== null ? entryPrice * (1 - stopLossPct / 100) : null
    takeProfitPrice = takeProfitPct !== null ? entryPrice * (1 + takeProfitPct / 100) : null
  }

  const closePosition = (
    barIdx: number,
    rawPrice: number,
    exitReason: Exclude<CustomStrategyBacktestExitReason, 'end_of_window'>
  ): void => {
    if (!inPosition) return
    const safeRaw = Math.max(CUSTOM_BACKTEST_EPS, rawPrice)
    const execSellPrice = Math.max(CUSTOM_BACKTEST_EPS, safeRaw * (1 - slippageRate))
    const grossProceeds = shares * execSellPrice
    const sellCommission = grossProceeds * commissionRate
    const netProceeds = Math.max(0, grossProceeds - sellCommission)
    const midValue = shares * safeRaw
    totalCostMajor += Math.max(0, midValue - netProceeds)

    cash += netProceeds
    const returnBps =
      entryAllocBudget > CUSTOM_BACKTEST_EPS
        ? normalizeZero(Math.round((netProceeds / entryAllocBudget - 1) * 10_000))
        : 0
    const holdingDays = Math.max(1, barIdx - entryIdx)

    internalTrades.push({
      entryDate,
      exitDate: dates[barIdx],
      entryPrice: roundTo(entryPrice, 4),
      exitPrice: roundTo(execSellPrice, 4),
      returnBps,
      holdingDays,
      exitReason,
      entryIdx,
      exitIdx: barIdx,
      netPnlMajor: netProceeds - entryAllocBudget,
      allocatedCapitalMajor: entryAllocBudget
    })

    shares = 0
    inPosition = false
    entryIdx = -1
    entryDate = ''
    entryPrice = 0
    entryAllocBudget = 0
    stopPrice = null
    takeProfitPrice = null
  }

  const checkIntradayRiskTriggers = (barIdx: number): boolean => {
    if (!inPosition) return false
    const open = opens[barIdx]
    const high = highs[barIdx]
    const low = lows[barIdx]

    // Conservative institutional ordering: check stop-loss before take-profit on the same bar
    if (stopPrice !== null && low <= stopPrice + CUSTOM_BACKTEST_EPS) {
      const fillPrice = open <= stopPrice ? open : stopPrice
      closePosition(barIdx, fillPrice, 'stop_loss')
      return true
    }
    if (takeProfitPrice !== null && high >= takeProfitPrice - CUSTOM_BACKTEST_EPS) {
      const fillPrice = open >= takeProfitPrice ? open : takeProfitPrice
      closePosition(barIdx, fillPrice, 'take_profit')
      return true
    }
    return false
  }

  for (let t = 0; t < n; t += 1) {
    let exitedViaRiskThisBar = false

    if (executionMode === 'next_open') {
      // 1. Execute prior bar's signal at bar t open
      if (pendingAction === 'exit' && inPosition) {
        closePosition(t, opens[t], 'strategy_exit')
      } else if (pendingAction === 'enter' && !inPosition) {
        openPosition(t, opens[t])
      }
      pendingAction = null

      // 2. Evaluate intraday SL/TP on bar t if holding
      if (inPosition) {
        exitedViaRiskThisBar = checkIntradayRiskTriggers(t)
      }

      // 3. Schedule next bar's open action strictly from bar t signal (<= t)
      if (t < n - 1) {
        if (inPosition && exitSignals[t]) {
          pendingAction = 'exit'
        } else if (!inPosition && !exitedViaRiskThisBar && entrySignals[t]) {
          pendingAction = 'enter'
        }
      }
    } else {
      // same_close mode: check intraday SL/TP for pre-existing position BEFORE close signal
      if (inPosition) {
        exitedViaRiskThisBar = checkIntradayRiskTriggers(t)
      }
      if (inPosition && exitSignals[t]) {
        closePosition(t, closes[t], 'strategy_exit')
      } else if (!inPosition && !exitedViaRiskThisBar && entrySignals[t] && t < n - 1) {
        openPosition(t, closes[t])
      }
    }

    const equity = cash + (inPosition ? shares * closes[t] : 0)
    const nav100 = initialCapital > CUSTOM_BACKTEST_EPS ? (equity / initialCapital) * 100 : 100
    rawNavs100[t] = nav100
    if (inPosition) {
      inPositionBars += 1
    }

    equityCurve[t] = {
      date: dates[t],
      strategyNav: roundTo(nav100, 4),
      benchmarkNav: roundTo(benchNavs100[t], 4),
      inPosition
    }
  }

  // Record end-of-window mark-to-market trade if still holding at close of final bar
  if (inPosition) {
    const finalClose = closes[n - 1]
    const mtmValue = shares * finalClose
    const returnBps =
      entryAllocBudget > CUSTOM_BACKTEST_EPS
        ? normalizeZero(Math.round((mtmValue / entryAllocBudget - 1) * 10_000))
        : 0
    internalTrades.push({
      entryDate,
      exitDate: dates[n - 1],
      entryPrice: roundTo(entryPrice, 4),
      exitPrice: roundTo(finalClose, 4),
      returnBps,
      holdingDays: Math.max(1, n - 1 - entryIdx),
      exitReason: 'end_of_window',
      entryIdx,
      exitIdx: n - 1,
      netPnlMajor: mtmValue - entryAllocBudget,
      allocatedCapitalMajor: entryAllocBudget
    })
  }

  const finalEquity = cash + (inPosition ? shares * closes[n - 1] : 0)
  const navRatio = initialCapital > CUSTOM_BACKTEST_EPS ? finalEquity / initialCapital : 1
  const totalReturnBps = normalizeZero(Math.round((navRatio - 1) * 10_000))

  const years = Math.max(1, n - 1) / TRADING_DAYS_PER_YEAR
  const cagr = navRatio > 0 ? Math.pow(navRatio, 1 / years) - 1 : -1
  const cagrBps = normalizeZero(Math.round(cagr * 10_000))

  const maxDrawdownBps = computeNavSliceMaxDrawdownBps(rawNavs100)
  const sharpeRatio = computeNavSliceSharpe(rawNavs100)

  const tradesCount = internalTrades.length
  const winningTrades = internalTrades.filter((tr) => tr.returnBps > 0).length
  const winRatePct = tradesCount > 0 ? roundTo((winningTrades / tradesCount) * 100, 2) : 0

  let grossProfitMajor = 0
  let grossLossMajor = 0
  let holdingDaysSum = 0
  for (const tr of internalTrades) {
    holdingDaysSum += tr.holdingDays
    if (tr.netPnlMajor > 0) {
      grossProfitMajor += tr.netPnlMajor
    } else if (tr.netPnlMajor < 0) {
      grossLossMajor += -tr.netPnlMajor
    }
  }

  let profitFactor: number | null = null
  if (tradesCount > 0) {
    if (grossLossMajor > CUSTOM_BACKTEST_EPS) {
      profitFactor = roundTo(Math.min(99.99, grossProfitMajor / grossLossMajor), 2)
    } else if (grossProfitMajor > CUSTOM_BACKTEST_EPS) {
      profitFactor = 99.99
    } else {
      profitFactor = 0
    }
  }

  const avgHoldingDays = tradesCount > 0 ? roundTo(holdingDaysSum / tradesCount, 2) : 0
  const benchmarkReturnBps =
    benchNavs100[0] > CUSTOM_BACKTEST_EPS
      ? normalizeZero(Math.round((benchNavs100[n - 1] / benchNavs100[0] - 1) * 10_000))
      : 0
  const excessReturnBps = normalizeZero(totalReturnBps - benchmarkReturnBps)
  const exposurePct = roundTo((inPositionBars / n) * 100, 2)
  const totalCostBps =
    initialCapital > CUSTOM_BACKTEST_EPS
      ? normalizeZero(Math.round((totalCostMajor / initialCapital) * 10_000))
      : 0

  const walkForward = buildCustomWalkForwardReport({
    dates,
    closes,
    rawNavs100,
    trades: internalTrades,
    locale
  })

  const trades: CustomStrategyBacktestTrade[] = internalTrades.map(
    ({ entryDate: ed, exitDate: xd, entryPrice: ep, exitPrice: xp, returnBps: rb, holdingDays: hd, exitReason: er }) => ({
      entryDate: ed,
      exitDate: xd,
      entryPrice: ep,
      exitPrice: xp,
      returnBps: rb,
      holdingDays: hd,
      exitReason: er
    })
  )

  return {
    strategyId: strategy.strategyId,
    strategyName,
    symbol: input.symbol,
    market: input.market,
    executionMode,
    simulationMode,
    isStaticScenarioSimulation,
    blockedReason: null,
    initialCapitalMinor,
    commissionBps,
    slippageBps,
    positionSizePct,
    stopLossPct,
    takeProfitPct,
    startDate: dates[0],
    endDate: dates[n - 1],
    barCount: n,
    insufficientData: false,
    insufficientDataReason: null,
    equityCurve,
    summary: {
      totalReturnBps,
      cagrBps,
      maxDrawdownBps,
      sharpeRatio,
      winRatePct,
      profitFactor,
      tradesCount,
      avgHoldingDays,
      benchmarkReturnBps,
      excessReturnBps,
      exposurePct,
      finalEquityMinor: Math.round(finalEquity * 100),
      totalCostBps
    },
    trades,
    walkForward,
    warnings,
    disclaimer,
    computedAt
  }
}

