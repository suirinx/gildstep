import { getAppLocale, tShared, type AppLocale } from '../i18n/core'
// Pure deterministic Decision Signal normalization, risk guardrails, lifecycle transitions,
// and 3d/7d/30d outcome evaluation engine (v0.7).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type {
  DecisionSignalAction,
  DecisionSignalRawState,
  DecisionSignalRecord,
  DecisionSignalStatsBucket,
  DecisionSignalStatsResult,
  DecisionSignalStatus,
  SignalHorizonEvaluation,
  SignalOutcomeHorizon,
  SignalOutcomeVerdict,
  StrategyLensId
} from '../types/domain'
import {
  DECISION_SIGNAL_ACTIONS,
  SIGNAL_OUTCOME_HORIZONS,
  STRATEGY_LENS_IDS
} from '../types/domain'
import { BPS_SCALE_BIGINT, mulDivHalfEven, toSafeNumber } from './money'

// ---------------------------------------------------------------------------
// 1. Canonical 8-State -> 5-Tier Action Normalization & Guardrails
// ---------------------------------------------------------------------------

const RAW_STATE_ALIASES: Record<string, DecisionSignalRawState> = {
  strong_buy: 'strong_buy',
  'strong-buy': 'strong_buy',
  strongbuy: 'strong_buy',
  强烈买入: 'strong_buy',
  积极买入: 'strong_buy',

  buy: 'buy',
  overweight: 'buy',
  买入: 'buy',
  建仓: 'buy',

  accumulate: 'accumulate',
  add: 'accumulate',
  dip_buy: 'accumulate',
  逢低加仓: 'accumulate',
  加仓: 'accumulate',
  增持: 'accumulate',

  hold: 'hold',
  neutral: 'hold',
  持有: 'hold',
  继续持有: 'hold',

  watch: 'watch',
  observe: 'watch',
  wait: 'watch',
  观望: 'watch',
  观察: 'watch',

  trim: 'trim',
  take_profit: 'trim',
  partial_sell: 'trim',
  逢高减仓: 'trim',
  止盈减仓: 'trim',

  reduce: 'reduce',
  underweight: 'reduce',
  减仓: 'reduce',
  减持: 'reduce',

  sell: 'sell',
  strong_sell: 'sell',
  'strong-sell': 'sell',
  strongsell: 'sell',
  exit: 'sell',
  avoid: 'sell',
  卖出: 'sell',
  清仓: 'sell',
  回避: 'sell'
}

const RAW_TO_CANONICAL_5TIER: Record<DecisionSignalRawState, DecisionSignalAction> = {
  strong_buy: 'strong_buy',
  buy: 'buy',
  accumulate: 'buy',
  hold: 'watch',
  watch: 'watch',
  trim: 'reduce',
  reduce: 'reduce',
  sell: 'sell'
}

export function getDecisionSignalLabels(locale = getAppLocale()): Record<DecisionSignalAction, string> {
  return {
    strong_buy: tShared(locale, 'agent:action_strong_buy'),
    buy: tShared(locale, 'agent:action_buy'),
    watch: tShared(locale, 'agent:action_watch'),
    reduce: tShared(locale, 'agent:action_reduce'),
    sell: tShared(locale, 'agent:action_sell')
  }
}

export const DECISION_SIGNAL_ACTION_LABELS = getDecisionSignalLabels('zh-CN')

export function normalizeSignalAction(rawAction: string): {
  canonicalRawState: DecisionSignalRawState
  canonicalAction: DecisionSignalAction
  recognized: boolean
} {
  const key = rawAction.trim().toLowerCase().replace(/\s+/g, '_')
  const matched = RAW_STATE_ALIASES[key] ?? RAW_STATE_ALIASES[rawAction.trim()]
  if (matched) {
    return {
      canonicalRawState: matched,
      canonicalAction: RAW_TO_CANONICAL_5TIER[matched],
      recognized: true
    }
  }
  return {
    canonicalRawState: 'watch',
    canonicalAction: 'watch',
    recognized: false
  }
}

export function scoreToExpectedAction(score: number): DecisionSignalAction {
  if (score >= 85) return 'strong_buy'
  if (score >= 65) return 'buy'
  if (score >= 40) return 'watch'
  if (score >= 20) return 'reduce'
  return 'sell'
}

export function isBullishAction(action: DecisionSignalAction): boolean {
  return action === 'strong_buy' || action === 'buy'
}

export function isBearishAction(action: DecisionSignalAction): boolean {
  return action === 'reduce' || action === 'sell'
}

export function isOppositeSignalDirection(
  a: DecisionSignalAction,
  b: DecisionSignalAction
): boolean {
  return (isBullishAction(a) && isBearishAction(b)) || (isBearishAction(a) && isBullishAction(b))
}

export interface SignalGuardrailResult {
  rawScore: number
  adjustedScore: number
  rawAction: string
  finalAction: DecisionSignalAction
  guardrailApplied: boolean
  guardrailReason: string | null
}

/**
 * Aligns LLM-emitted score (0..100) and raw action against deterministic risk guardrails.
 * Always preserves original `rawScore` & `rawAction` for auditability while computing
 * conservative `adjustedScore`, `finalAction`, and `guardrailReason` when score vs action diverges.
 */
export function applySignalGuardrail(input: {
  rawScore: number
  rawAction: string
}, locale: AppLocale = getAppLocale()): SignalGuardrailResult {
  const clampedRawScore = Math.max(0, Math.min(100, Math.round(input.rawScore)))
  const { canonicalAction, recognized } = normalizeSignalAction(input.rawAction)

  if (!recognized) {
    return {
      rawScore: clampedRawScore,
      adjustedScore: Math.min(Math.max(clampedRawScore, 40), 60),
      rawAction: input.rawAction,
      finalAction: 'watch',
      guardrailApplied: true,
      guardrailReason: tShared(locale, 'agent:signal_unknown', { action: input.rawAction })
    }
  }

  // Case 1: Hard directional contradiction between score and action
  if (isBullishAction(canonicalAction) && clampedRawScore <= 39) {
    return {
      rawScore: clampedRawScore,
      adjustedScore: 50,
      rawAction: input.rawAction,
      finalAction: 'watch',
      guardrailApplied: true,
      guardrailReason: tShared(locale, 'agent:signal_tooLow', { score: clampedRawScore, action: canonicalAction })
    }
  }
  if (isBearishAction(canonicalAction) && clampedRawScore >= 65) {
    return {
      rawScore: clampedRawScore,
      adjustedScore: 50,
      rawAction: input.rawAction,
      finalAction: 'watch',
      guardrailApplied: true,
      guardrailReason: tShared(locale, 'agent:signal_tooHigh', { score: clampedRawScore, action: canonicalAction })
    }
  }

  // Case 2: Over-conviction mismatch (downgrade aggressively stated action to match score band)
  if (canonicalAction === 'strong_buy' && clampedRawScore < 75) {
    const downgraded: DecisionSignalAction = clampedRawScore >= 55 ? 'buy' : 'watch'
    return {
      rawScore: clampedRawScore,
      adjustedScore: clampedRawScore,
      rawAction: input.rawAction,
      finalAction: downgraded,
      guardrailApplied: true,
      guardrailReason: tShared(locale, 'agent:signal_strongBuy', { score: clampedRawScore, action: downgraded })
    }
  }

  if (canonicalAction === 'buy' && clampedRawScore < 55) {
    return {
      rawScore: clampedRawScore,
      adjustedScore: clampedRawScore,
      rawAction: input.rawAction,
      finalAction: 'watch',
      guardrailApplied: true,
      guardrailReason: tShared(locale, 'agent:signal_buy', { score: clampedRawScore })
    }
  }

  if (canonicalAction === 'sell' && clampedRawScore > 45) {
    const downgraded: DecisionSignalAction = clampedRawScore <= 55 ? 'reduce' : 'watch'
    return {
      rawScore: clampedRawScore,
      adjustedScore: clampedRawScore,
      rawAction: input.rawAction,
      finalAction: downgraded,
      guardrailApplied: true,
      guardrailReason: tShared(locale, 'agent:signal_sell', { score: clampedRawScore, action: downgraded })
    }
  }

  if (canonicalAction === 'reduce' && clampedRawScore > 55) {
    return {
      rawScore: clampedRawScore,
      adjustedScore: clampedRawScore,
      rawAction: input.rawAction,
      finalAction: 'watch',
      guardrailApplied: true,
      guardrailReason: tShared(locale, 'agent:signal_reduce', { score: clampedRawScore })
    }
  }

  // Case 3: Neutral `watch` action paired with extreme score — clamp adjustedScore to neutral band for clarity
  if (canonicalAction === 'watch' && (clampedRawScore >= 85 || clampedRawScore <= 15)) {
    const alignedScore = clampedRawScore >= 85 ? 64 : 40
    return {
      rawScore: clampedRawScore,
      adjustedScore: alignedScore,
      rawAction: input.rawAction,
      finalAction: 'watch',
      guardrailApplied: true,
      guardrailReason: tShared(locale, 'agent:signal_watch', { score: clampedRawScore, adjusted: alignedScore })
    }
  }

  return {
    rawScore: clampedRawScore,
    adjustedScore: clampedRawScore,
    rawAction: input.rawAction,
    finalAction: canonicalAction,
    guardrailApplied: false,
    guardrailReason: null
  }
}

// ---------------------------------------------------------------------------
// 2. Signal Lifecycle State Machine & Opposite-Signal Invalidation
// ---------------------------------------------------------------------------

const ALLOWED_TRANSITIONS: Record<DecisionSignalStatus, ReadonlySet<DecisionSignalStatus>> = {
  active: new Set(['expired', 'invalidated', 'closed', 'archived']),
  expired: new Set(['archived']),
  invalidated: new Set(['archived']),
  closed: new Set(['archived']),
  archived: new Set()
}

export function canTransitionSignalStatus(
  from: DecisionSignalStatus,
  to: DecisionSignalStatus
): boolean {
  if (from === to) return true
  return ALLOWED_TRANSITIONS[from].has(to)
}

export interface SignalLifecycleTransition {
  signalId: string
  fromStatus: DecisionSignalStatus
  nextStatus: DecisionSignalStatus
  statusReason: string
  supersededBySignalId: string | null
}

/**
 * When a new active signal arrives for `(instrument, strategyLens)`, any previous `active`
 * signal on the SAME resolved instrument and `strategyLens` with an OPPOSITE direction
 * (bullish vs bearish) MUST be transitioned to `invalidated`.
 *
 * Strict identity requirement (never falls back to ambiguous symbol-only matching):
 * requires EITHER matching non-null `assetId` OR matching non-null `(market, normalizedSymbol)`.
 */
export function reconcileActiveSignalsOnNewSignal(
  existingSignals: DecisionSignalRecord[],
  incoming: Pick<DecisionSignalRecord, 'id' | 'symbol' | 'strategyLens' | 'finalAction'> & {
    assetId?: string | null
    market?: DecisionSignalRecord['market']
  }
): SignalLifecycleTransition[] {
  const normSymbol = incoming.symbol.trim().toUpperCase()
  const transitions: SignalLifecycleTransition[] = []

  for (const sig of existingSignals) {
    if (sig.id === incoming.id) continue
    if (sig.status !== 'active') continue
    if (sig.strategyLens !== incoming.strategyLens) continue

    let sameInstrument = false
    if (sig.assetId && incoming.assetId) {
      sameInstrument = sig.assetId === incoming.assetId
    } else if (sig.market && incoming.market) {
      sameInstrument =
        sig.symbol.trim().toUpperCase() === normSymbol && sig.market === incoming.market
    } else {
      // Ambiguous instrument identity (missing assetId/market on at least one side): never auto-invalidate
      sameInstrument = false
    }
    if (!sameInstrument) continue

    if (isOppositeSignalDirection(sig.finalAction, incoming.finalAction)) {
      transitions.push({
        signalId: sig.id,
        fromStatus: 'active',
        nextStatus: 'invalidated',
        statusReason: tShared(getAppLocale(), 'agent:signal_opposite', { lens: incoming.strategyLens, action: incoming.finalAction }),
        supersededBySignalId: incoming.id
      })
    }
  }

  return transitions
}

/**
 * Identifies active signals past their `expiresAtDate` relative to `asOfDate`.
 */
export function findExpiredActiveSignals(
  signals: DecisionSignalRecord[],
  asOfDate: string
): SignalLifecycleTransition[] {
  const transitions: SignalLifecycleTransition[] = []
  for (const sig of signals) {
    if (sig.status !== 'active') continue
    if (sig.expiresAtDate && sig.expiresAtDate < asOfDate) {
      transitions.push({
        signalId: sig.id,
        fromStatus: 'active',
        nextStatus: 'expired',
        statusReason: tShared(getAppLocale(), 'agent:signal_expired', { date: sig.expiresAtDate }),
        supersededBySignalId: null
      })
    }
  }
  return transitions
}

// ---------------------------------------------------------------------------
// 3. Horizon Outcome Evaluator (3d / 7d / 30d / 60d) & Statistics Aggregation
// ---------------------------------------------------------------------------

export const HORIZON_DAYS: Record<SignalOutcomeHorizon, number> = {
  '3d': 3,
  '7d': 7,
  '30d': 30,
  '60d': 60
}

export const SIGNAL_STATS_MIN_SAMPLE = 10

export function addCalendarDays(isoDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate)
  if (!match) return isoDate
  const dt = new Date(
    Date.UTC(
      Number.parseInt(match[1], 10),
      Number.parseInt(match[2], 10) - 1,
      Number.parseInt(match[3], 10) + days
    )
  )
  const y = dt.getUTCFullYear()
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * Deterministically advances (or rewinds) an ISO YYYY-MM-DD date by `tradingDays`
 * weekday trading days, skipping Saturday (6) and Sunday (0).
 */
export function addWeekdayTradingDays(isoDate: string, tradingDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate)
  if (!match) return isoDate
  const steps = Math.trunc(tradingDays)
  const dt = new Date(
    Date.UTC(
      Number.parseInt(match[1], 10),
      Number.parseInt(match[2], 10) - 1,
      Number.parseInt(match[3], 10)
    )
  )
  if (steps === 0) {
    return isoDate
  }
  const dir = steps > 0 ? 1 : -1
  let remaining = Math.abs(steps)
  while (remaining > 0) {
    dt.setUTCDate(dt.getUTCDate() + dir)
    const dow = dt.getUTCDay()
    if (dow !== 0 && dow !== 6) {
      remaining -= 1
    }
  }
  const y = dt.getUTCFullYear()
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export interface CreateInitialSignalOutcomesOptions {
  resolveTargetDate?: (days: number) => {
    targetDate: string
    calendarMode: 'trading_day' | 'calendar_day'
  }
}

export function createInitialSignalOutcomes(
  entryDate: string,
  options?: CreateInitialSignalOutcomesOptions
): Record<SignalOutcomeHorizon, SignalHorizonEvaluation> {
  const resolveTarget =
    options?.resolveTargetDate ??
    ((days: number) => ({
      targetDate: addWeekdayTradingDays(entryDate, days),
      calendarMode: 'trading_day' as const
    }))

  const makeEntry = (horizon: SignalOutcomeHorizon): SignalHorizonEvaluation => {
    const { targetDate, calendarMode } = resolveTarget(HORIZON_DAYS[horizon])
    return {
      horizon,
      targetDate,
      observedDate: null,
      observedPriceScaled: null,
      returnBps: null,
      verdict: 'pending',
      evaluatedAt: null,
      calendarMode,
      baselinePriceScaled: null,
      benchmarkCode: null,
      benchmarkReturnBps: null,
      excessReturnBps: null,
      mfeBps: null,
      maeBps: null
    }
  }

  return {
    '3d': makeEntry('3d'),
    '7d': makeEntry('7d'),
    '30d': makeEntry('30d'),
    '60d': makeEntry('60d')
  }
}

export interface EvaluateSignalOutcomeInput {
  action: DecisionSignalAction
  entryPriceScaled: number | null
  /** Authoritative market-observed baseline price on or before entryDate; takes precedence over entryPriceScaled when > 0 */
  baselinePriceScaled?: number | null
  observedPriceScaled: number | null
  horizon: SignalOutcomeHorizon
  targetDate: string
  observedDate: string | null
  evaluatedAt?: string | null
  /** Deadband in bps within which directional outcome is classified as neutral (default 100 bps = 1.00%) */
  neutralBandBps?: number
  calendarMode?: 'trading_day' | 'calendar_day'
  benchmarkCode?: string | null
  benchmarkEntryPriceScaled?: number | null
  benchmarkObservedPriceScaled?: number | null
  windowHighPriceScaled?: number | null
  windowLowPriceScaled?: number | null
}

/**
 * Evaluates a single signal horizon (`3d`, `7d`, `30d`, `60d`) using exact BigInt bps math.
 * - Uses `baselinePriceScaled ?? entryPriceScaled` as authoritative baseline.
 * - Bullish (`strong_buy`, `buy`): returnBps >= neutralBandBps -> hit; <= -neutralBandBps -> miss; else neutral
 * - Bearish (`reduce`, `sell`): returnBps <= -neutralBandBps -> hit; >= neutralBandBps -> miss; else neutral
 * - Watch (`watch`): always neutral once observed price exists (never fabricates directional hit/miss)
 * - Computes optional benchmark return / excess return and directional MFE/MAE when inputs are provided.
 */
export function evaluateSignalOutcome(
  input: EvaluateSignalOutcomeInput
): SignalHorizonEvaluation {
  const neutralBand = Math.max(0, Math.trunc(input.neutralBandBps ?? 100))
  const effectiveBaseline =
    input.baselinePriceScaled != null && input.baselinePriceScaled > 0
      ? Math.trunc(input.baselinePriceScaled)
      : input.entryPriceScaled != null && input.entryPriceScaled > 0
        ? Math.trunc(input.entryPriceScaled)
        : null

  if (
    effectiveBaseline == null ||
    input.observedPriceScaled == null ||
    input.observedPriceScaled <= 0 ||
    !input.observedDate
  ) {
    return {
      horizon: input.horizon,
      targetDate: input.targetDate,
      observedDate: input.observedDate ?? null,
      observedPriceScaled: input.observedPriceScaled ?? null,
      returnBps: null,
      verdict: 'pending',
      evaluatedAt: null,
      ...(input.calendarMode ? { calendarMode: input.calendarMode } : {}),
      baselinePriceScaled: effectiveBaseline,
      benchmarkCode: input.benchmarkCode ?? null,
      benchmarkReturnBps: null,
      excessReturnBps: null,
      mfeBps: null,
      maeBps: null
    }
  }

  const baseBig = BigInt(effectiveBaseline)
  const observedBig = BigInt(Math.trunc(input.observedPriceScaled))
  const returnBps = toSafeNumber(
    mulDivHalfEven(observedBig - baseBig, BPS_SCALE_BIGINT, baseBig),
    'signalOutcome.returnBps'
  )

  let verdict: SignalOutcomeVerdict = 'neutral'
  if (isBullishAction(input.action)) {
    if (returnBps >= neutralBand) verdict = 'hit'
    else if (returnBps <= -neutralBand) verdict = 'miss'
    else verdict = 'neutral'
  } else if (isBearishAction(input.action)) {
    if (returnBps <= -neutralBand) verdict = 'hit'
    else if (returnBps >= neutralBand) verdict = 'miss'
    else verdict = 'neutral'
  } else {
    verdict = 'neutral'
  }

  let benchmarkReturnBps: number | null = null
  let excessReturnBps: number | null = null
  if (
    input.benchmarkEntryPriceScaled != null &&
    input.benchmarkEntryPriceScaled > 0 &&
    input.benchmarkObservedPriceScaled != null &&
    input.benchmarkObservedPriceScaled > 0
  ) {
    const bmEntryBig = BigInt(Math.trunc(input.benchmarkEntryPriceScaled))
    const bmObsBig = BigInt(Math.trunc(input.benchmarkObservedPriceScaled))
    benchmarkReturnBps = toSafeNumber(
      mulDivHalfEven(bmObsBig - bmEntryBig, BPS_SCALE_BIGINT, bmEntryBig),
      'signalOutcome.benchmarkReturnBps'
    )
    excessReturnBps = returnBps - benchmarkReturnBps
  }

  let mfeBps: number | null = null
  let maeBps: number | null = null
  const hasHigh = input.windowHighPriceScaled != null && input.windowHighPriceScaled > 0
  const hasLow = input.windowLowPriceScaled != null && input.windowLowPriceScaled > 0
  if (hasHigh || hasLow) {
    const highBig = hasHigh ? BigInt(Math.trunc(input.windowHighPriceScaled!)) : null
    const lowBig = hasLow ? BigInt(Math.trunc(input.windowLowPriceScaled!)) : null
    if (isBearishAction(input.action)) {
      if (lowBig !== null) {
        const rawMfe = toSafeNumber(
          mulDivHalfEven(baseBig - lowBig, BPS_SCALE_BIGINT, baseBig),
          'signalOutcome.mfeBps'
        )
        mfeBps = Math.max(0, rawMfe)
      }
      if (highBig !== null) {
        const rawMae = toSafeNumber(
          mulDivHalfEven(baseBig - highBig, BPS_SCALE_BIGINT, baseBig),
          'signalOutcome.maeBps'
        )
        maeBps = Math.min(0, rawMae)
      }
    } else {
      if (highBig !== null) {
        const rawMfe = toSafeNumber(
          mulDivHalfEven(highBig - baseBig, BPS_SCALE_BIGINT, baseBig),
          'signalOutcome.mfeBps'
        )
        mfeBps = Math.max(0, rawMfe)
      }
      if (lowBig !== null) {
        const rawMae = toSafeNumber(
          mulDivHalfEven(lowBig - baseBig, BPS_SCALE_BIGINT, baseBig),
          'signalOutcome.maeBps'
        )
        maeBps = Math.min(0, rawMae)
      }
    }
  }

  return {
    horizon: input.horizon,
    targetDate: input.targetDate,
    observedDate: input.observedDate,
    observedPriceScaled: Math.trunc(input.observedPriceScaled),
    returnBps,
    verdict,
    evaluatedAt: input.evaluatedAt ?? new Date().toISOString(),
    ...(input.calendarMode ? { calendarMode: input.calendarMode } : {}),
    baselinePriceScaled: effectiveBaseline,
    benchmarkCode: input.benchmarkCode ?? null,
    benchmarkReturnBps,
    excessReturnBps,
    mfeBps,
    maeBps
  }
}

interface StatsAccumulator {
  returnBpsSum: bigint
  excessReturnBpsSum: bigint
  excessReturnCount: number
  mfeBpsSum: bigint
  mfeCount: number
  maeBpsSum: bigint
  maeCount: number
}

function createEmptyStatsAccumulator(): StatsAccumulator {
  return {
    returnBpsSum: 0n,
    excessReturnBpsSum: 0n,
    excessReturnCount: 0,
    mfeBpsSum: 0n,
    mfeCount: 0,
    maeBpsSum: 0n,
    maeCount: 0
  }
}

function createEmptyStatsBucket(key: string): DecisionSignalStatsBucket {
  return {
    key,
    totalSignals: 0,
    evaluatedCount: 0,
    hitCount: 0,
    missCount: 0,
    neutralCount: 0,
    pendingCount: 0,
    hitRateBps: null,
    avgReturnBps: null,
    avgExcessReturnBps: null,
    avgMfeBps: null,
    avgMaeBps: null,
    sampleSufficient: false
  }
}

function finalizeBucket(bucket: DecisionSignalStatsBucket, acc: StatsAccumulator): void {
  const directionalTotal = bucket.hitCount + bucket.missCount
  bucket.hitRateBps =
    directionalTotal > 0
      ? toSafeNumber(
          mulDivHalfEven(BigInt(bucket.hitCount), BPS_SCALE_BIGINT, BigInt(directionalTotal)),
          `signalStats.${bucket.key}.hitRateBps`
        )
      : null
  bucket.avgReturnBps =
    bucket.evaluatedCount > 0
      ? toSafeNumber(
          mulDivHalfEven(acc.returnBpsSum, 1n, BigInt(bucket.evaluatedCount)),
          `signalStats.${bucket.key}.avgReturnBps`
        )
      : null
  bucket.avgExcessReturnBps =
    acc.excessReturnCount > 0
      ? toSafeNumber(
          mulDivHalfEven(acc.excessReturnBpsSum, 1n, BigInt(acc.excessReturnCount)),
          `signalStats.${bucket.key}.avgExcessReturnBps`
        )
      : null
  bucket.avgMfeBps =
    acc.mfeCount > 0
      ? toSafeNumber(
          mulDivHalfEven(acc.mfeBpsSum, 1n, BigInt(acc.mfeCount)),
          `signalStats.${bucket.key}.avgMfeBps`
        )
      : null
  bucket.avgMaeBps =
    acc.maeCount > 0
      ? toSafeNumber(
          mulDivHalfEven(acc.maeBpsSum, 1n, BigInt(acc.maeCount)),
          `signalStats.${bucket.key}.avgMaeBps`
        )
      : null
  bucket.sampleSufficient = bucket.evaluatedCount >= SIGNAL_STATS_MIN_SAMPLE
}

function pickLatestEvaluatedOutcome(
  outcomes: Record<SignalOutcomeHorizon, SignalHorizonEvaluation>
): SignalHorizonEvaluation | undefined {
  if (outcomes['60d'] && outcomes['60d'].verdict !== 'pending') return outcomes['60d']
  if (outcomes['30d'] && outcomes['30d'].verdict !== 'pending') return outcomes['30d']
  if (outcomes['7d'] && outcomes['7d'].verdict !== 'pending') return outcomes['7d']
  return outcomes['3d']
}

/**
 * Computes signal hit-rate, average return, excess return, MFE/MAE, and sample-sufficiency
 * statistics grouped by horizon (`3d`/`7d`/`30d`/`60d`), canonical 5-tier action, and strategy lens.
 */
export function computeDecisionSignalStats(
  signals: DecisionSignalRecord[]
): DecisionSignalStatsResult {
  const byHorizon = {} as Record<SignalOutcomeHorizon, DecisionSignalStatsBucket>
  const horizonAcc = {} as Record<SignalOutcomeHorizon, StatsAccumulator>
  for (const h of SIGNAL_OUTCOME_HORIZONS) {
    byHorizon[h] = createEmptyStatsBucket(h)
    horizonAcc[h] = createEmptyStatsAccumulator()
  }

  const byAction = {} as Record<DecisionSignalAction, DecisionSignalStatsBucket>
  const actionAcc = {} as Record<DecisionSignalAction, StatsAccumulator>
  for (const a of DECISION_SIGNAL_ACTIONS) {
    byAction[a] = createEmptyStatsBucket(a)
    actionAcc[a] = createEmptyStatsAccumulator()
  }

  const byStrategyLens = {} as Record<StrategyLensId, DecisionSignalStatsBucket>
  const lensAcc = {} as Record<StrategyLensId, StatsAccumulator>
  for (const lens of STRATEGY_LENS_IDS) {
    byStrategyLens[lens] = createEmptyStatsBucket(lens)
    lensAcc[lens] = createEmptyStatsAccumulator()
  }

  let activeCount = 0

  const recordOutcome = (
    bucket: DecisionSignalStatsBucket,
    acc: StatsAccumulator,
    ev: SignalHorizonEvaluation | undefined
  ): void => {
    bucket.totalSignals += 1
    if (!ev || ev.verdict === 'pending') {
      bucket.pendingCount += 1
      return
    }
    bucket.evaluatedCount += 1
    if (ev.verdict === 'hit') bucket.hitCount += 1
    else if (ev.verdict === 'miss') bucket.missCount += 1
    else bucket.neutralCount += 1
    if (ev.returnBps != null) {
      acc.returnBpsSum += BigInt(Math.trunc(ev.returnBps))
    }
    if (ev.excessReturnBps != null) {
      acc.excessReturnBpsSum += BigInt(Math.trunc(ev.excessReturnBps))
      acc.excessReturnCount += 1
    }
    if (ev.mfeBps != null) {
      acc.mfeBpsSum += BigInt(Math.trunc(ev.mfeBps))
      acc.mfeCount += 1
    }
    if (ev.maeBps != null) {
      acc.maeBpsSum += BigInt(Math.trunc(ev.maeBps))
      acc.maeCount += 1
    }
  }

  for (const sig of signals) {
    if (sig.status === 'active') activeCount += 1

    for (const h of SIGNAL_OUTCOME_HORIZONS) {
      recordOutcome(byHorizon[h], horizonAcc[h], sig.outcomes?.[h])
    }

    const latestOutcome = pickLatestEvaluatedOutcome(sig.outcomes)
    recordOutcome(byAction[sig.finalAction], actionAcc[sig.finalAction], latestOutcome)
    recordOutcome(byStrategyLens[sig.strategyLens], lensAcc[sig.strategyLens], latestOutcome)
  }

  for (const h of SIGNAL_OUTCOME_HORIZONS) {
    finalizeBucket(byHorizon[h], horizonAcc[h])
  }
  for (const a of DECISION_SIGNAL_ACTIONS) {
    finalizeBucket(byAction[a], actionAcc[a])
  }
  for (const lens of STRATEGY_LENS_IDS) {
    finalizeBucket(byStrategyLens[lens], lensAcc[lens])
  }

  return {
    totalSignals: signals.length,
    activeCount,
    byHorizon,
    byAction,
    byStrategyLens
  }
}
