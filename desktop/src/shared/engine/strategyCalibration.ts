// Pure deterministic Bayesian Strategy Credibility Calibration & Active Signal Reassessment
// engine for Gildstep v1.2.0.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { getAppLocale, type AppLocale } from '../i18n/core'
import { isBearishAction } from './decisionSignals'
import { normalizeInstrumentIdentity } from './instrumentIdentity'
import { PRICE_SCALE } from './money'
import {
  DECLARATIVE_STRATEGY_IDS,
  STRATEGY_LENS_IDS,
  type DecisionSignalRecord,
  type DecisionSignalStatsResult,
  type DeclarativeStrategyId,
  type Market,
  type SignalReassessmentItem,
  type StrategyCalibrationAndReassessmentResult,
  type StrategyCredibilityBucket,
  type StrategyCredibilitySummary,
  type StrategyLensId,
  type StrategyPosteriorWeightEntry
} from '../types/domain'

export type {
  SignalReassessmentItem,
  StrategyCredibilityBucket,
  StrategyCredibilitySummary,
  StrategyPosteriorWeightEntry
}

export type SignalReassessmentRecommendedStatus = SignalReassessmentItem['recommendedStatus']

export interface ComputeBayesianCredibilityOptions {
  priorHitRatePct?: number
  priorWeightN?: number
  minSampleSufficient?: number
  locale?: AppLocale
  nowIso?: string
}

export interface ReassessActiveSignalsInput {
  signals: readonly DecisionSignalRecord[]
  latestPriceByKey: ReadonlyMap<string, number>
  nowIso: string
  staleAfterDays?: number
  locale?: AppLocale
}

const EPS = 1e-9
const ADVERSE_DRIFT_THRESHOLD = 0.12
const MS_PER_DAY = 86_400_000

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

function getStrategyLensDisplayName(lens: StrategyLensId, locale: AppLocale): string {
  const isEn = locale === 'en'
  switch (lens) {
    case 'rebalance_value':
      return isEn ? 'Rebalance & Value' : '再平衡价值'
    case 'quality_growth':
      return isEn ? 'Quality Growth' : '优质成长'
    case 'trend_anti_chase':
      return isEn ? 'Trend Anti-Chase' : '趋势防追高'
    case 'crisis_hedge':
      return isEn ? 'Crisis Hedge' : '危机对冲'
    case 'dividend_cashflow':
      return isEn ? 'Dividend Cashflow' : '红利现金流'
  }
}

/**
 * Computes Beta-Binomial Bayesian smoothed hit rates and bounded credibility weights `[0.5, 1.5]`
 * across every `StrategyLensId`.
 * Strictly keeps `suggestedWeight = 1.0` whenever `evaluatedSamples < minSampleSufficient`.
 */
export function computeBayesianStrategyCredibilityPure(
  stats: DecisionSignalStatsResult,
  options: ComputeBayesianCredibilityOptions = {}
): StrategyCredibilitySummary {
  const locale: AppLocale = options.locale ?? getAppLocale()
  const isEn = locale === 'en'
  const priorHitRatePct = clamp(
    Number.isFinite(options.priorHitRatePct) ? options.priorHitRatePct! : 50,
    0,
    100
  )
  const priorWeightN = Math.max(
    1,
    Number.isFinite(options.priorWeightN) ? options.priorWeightN! : 10
  )
  const minSampleSufficient = Math.max(
    1,
    Math.trunc(Number.isFinite(options.minSampleSufficient) ? options.minSampleSufficient! : 10)
  )
  const computedAt = options.nowIso ?? new Date().toISOString()

  const buckets: StrategyCredibilityBucket[] = STRATEGY_LENS_IDS.map((strategyLens) => {
    const bucket = stats.byStrategyLens?.[strategyLens]
    const totalSamples = Math.max(0, Math.trunc(bucket?.totalSignals ?? 0))
    const evaluatedSamples = Math.max(0, Math.trunc(bucket?.evaluatedCount ?? 0))
    const rawHits = Math.max(0, Math.trunc(bucket?.hitCount ?? 0))

    let rawHitRatePct: number | null = null
    if (bucket?.hitRateBps !== null && bucket?.hitRateBps !== undefined && Number.isFinite(bucket.hitRateBps)) {
      rawHitRatePct = roundTo(clamp(bucket.hitRateBps / 100, 0, 100), 2)
    } else if (evaluatedSamples > 0) {
      rawHitRatePct = roundTo(clamp((rawHits / evaluatedSamples) * 100, 0, 100), 2)
    }

    const smoothedRaw =
      ((rawHits + priorWeightN * (priorHitRatePct / 100)) / (evaluatedSamples + priorWeightN)) * 100
    const smoothedHitRatePct = roundTo(clamp(smoothedRaw, 0, 100), 2)

    const avgExcessReturnBps =
      bucket?.avgExcessReturnBps !== null &&
      bucket?.avgExcessReturnBps !== undefined &&
      Number.isFinite(bucket.avgExcessReturnBps)
        ? Math.trunc(bucket.avgExcessReturnBps)
        : null

    const isSampleSufficient = evaluatedSamples >= minSampleSufficient
    const suggestedWeight = isSampleSufficient
      ? roundTo(clamp(1.0 + ((smoothedHitRatePct - 50) / 50) * 0.5, 0.5, 1.5), 4)
      : 1.0

    const lensLabel = getStrategyLensDisplayName(strategyLens, locale)
    const rationale = !isSampleSufficient
      ? isEn
        ? `${lensLabel}: ${evaluatedSamples}/${minSampleSufficient} evaluated samples; neutral 1.00x weight retained (Bayesian smoothed hit rate ${smoothedHitRatePct.toFixed(1)}%).`
        : `${lensLabel}：已评估样本 ${evaluatedSamples}/${minSampleSufficient} 笔，样本不足保持中性权重 1.00x（贝叶斯平滑胜率 ${smoothedHitRatePct.toFixed(1)}%）。`
      : isEn
        ? `${lensLabel}: ${evaluatedSamples} evaluated samples, Bayesian smoothed hit rate ${smoothedHitRatePct.toFixed(1)}% -> suggested weight ${suggestedWeight.toFixed(2)}x.`
        : `${lensLabel}：已评估 ${evaluatedSamples} 笔样本，贝叶斯平滑胜率 ${smoothedHitRatePct.toFixed(1)}%，建议校准权重 ${suggestedWeight.toFixed(2)}x。`

    return {
      strategyLens,
      totalSamples,
      evaluatedSamples,
      rawHitRatePct,
      smoothedHitRatePct,
      avgExcessReturnBps,
      suggestedWeight,
      isSampleSufficient,
      rationale
    }
  })

  return {
    computedAt,
    priorHitRatePct: roundTo(priorHitRatePct, 2),
    priorWeightN: roundTo(priorWeightN, 2),
    buckets,
    resetSupported: true
  }
}

/**
 * Maps every built-in declarative strategy ID (22 strategies) to its corresponding
 * Bayesian credibility lens for posterior consensus weighting.
 */
export const DECLARATIVE_STRATEGY_LENS_MAP: Readonly<
  Record<DeclarativeStrategyId, StrategyLensId>
> = {
  ma_golden_cross: 'trend_anti_chase',
  rsi_mean_reversion: 'rebalance_value',
  volume_breakout: 'trend_anti_chase',
  shrink_pullback: 'trend_anti_chase',
  bollinger_squeeze: 'trend_anti_chase',
  turtle_donchian: 'trend_anti_chase',
  vcp_breakout: 'trend_anti_chase',
  growth_quality: 'quality_growth',
  low_vol_dividend: 'dividend_cashflow',
  portfolio_rebalance: 'rebalance_value',
  vcp_volatility_contraction: 'trend_anti_chase',
  bollinger_squeeze_release: 'trend_anti_chase',
  turtle_donchian_breakout: 'trend_anti_chase',
  shrink_volume_pullback: 'trend_anti_chase',
  bottom_volume_accumulation: 'rebalance_value',
  box_range_oscillation: 'rebalance_value',
  one_yang_three_yin: 'trend_anti_chase',
  chan_divergence_pivot: 'rebalance_value',
  wave_impulse_pullback: 'trend_anti_chase',
  momentum_quality_rank: 'quality_growth',
  dragon_head_leader: 'trend_anti_chase',
  expectation_repricing_catalyst: 'trend_anti_chase'
}

export interface DirectStrategyCalibrationItem {
  strategyId: string
  evaluatedSamples: number
  suggestedWeight?: number
  weight?: number
  smoothedHitRatePct?: number | null
  isSampleSufficient?: boolean
}

export type PosteriorCalibrationItemInput =
  | StrategyCredibilityBucket
  | DirectStrategyCalibrationItem

export type PosteriorCalibrationSourceInput =
  | readonly PosteriorCalibrationItemInput[]
  | StrategyCredibilitySummary
  | StrategyCalibrationAndReassessmentResult
  | null
  | undefined

export interface BuildPosteriorWeightsMapOptions {
  minSampleSufficient?: number
}

function resolvePosteriorWeightEntry(
  rawWeight: number | undefined,
  evaluatedSamplesRaw: number,
  smoothedHitRatePctRaw: number | null | undefined,
  isSampleSufficientFlag: boolean | undefined,
  minSampleSufficient: number
): StrategyPosteriorWeightEntry {
  const evaluatedSamples = Math.max(
    0,
    Math.trunc(Number.isFinite(evaluatedSamplesRaw) ? evaluatedSamplesRaw : 0)
  )
  const smoothedHitRatePct =
    typeof smoothedHitRatePctRaw === 'number' && Number.isFinite(smoothedHitRatePctRaw)
      ? roundTo(clamp(smoothedHitRatePctRaw, 0, 100), 2)
      : null

  const meetsSampleFloor =
    evaluatedSamples >= minSampleSufficient && isSampleSufficientFlag !== false

  if (!meetsSampleFloor) {
    return {
      weight: 1.0,
      evaluatedSamples,
      smoothedHitRatePct
    }
  }

  let effectiveWeight = 1.0
  if (typeof rawWeight === 'number' && Number.isFinite(rawWeight)) {
    effectiveWeight = roundTo(clamp(rawWeight, 0.5, 1.5), 4)
  } else if (smoothedHitRatePct !== null) {
    effectiveWeight = roundTo(clamp(1.0 + ((smoothedHitRatePct - 50) / 50) * 0.5, 0.5, 1.5), 4)
  }

  return {
    weight: effectiveWeight,
    evaluatedSamples,
    smoothedHitRatePct
  }
}

/**
 * Pure helper bridging `strategyCalibration.ts` Bayesian credibility outputs
 * (buckets, credibility summary, full calibration result, or per-strategy items)
 * into `weightsByStrategyId` for `computeStrategyConsensus`.
 * Strictly enforces Beta-Binomial `[0.5, 1.5]` bounds and `1.00x` neutral fallback
 * whenever `evaluatedSamples < minSampleSufficient` (default 10).
 */
export function buildPosteriorWeightsMap(
  calibrationItems: PosteriorCalibrationSourceInput,
  options: BuildPosteriorWeightsMapOptions = {}
): Record<string, StrategyPosteriorWeightEntry> {
  if (!calibrationItems) return {}

  const minSampleSufficient = Math.max(
    1,
    Math.trunc(Number.isFinite(options.minSampleSufficient) ? options.minSampleSufficient! : 10)
  )

  let items: readonly PosteriorCalibrationItemInput[]
  if (Array.isArray(calibrationItems)) {
    items = calibrationItems
  } else if ('credibility' in calibrationItems && calibrationItems.credibility) {
    items = calibrationItems.credibility.buckets ?? []
  } else if ('buckets' in calibrationItems) {
    items = calibrationItems.buckets ?? []
  } else {
    items = []
  }

  const byLens = new Map<StrategyLensId, StrategyPosteriorWeightEntry>()
  const directByStrategyId = new Map<string, StrategyPosteriorWeightEntry>()

  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    if ('strategyId' in item && typeof item.strategyId === 'string' && item.strategyId.trim().length > 0) {
      const entry = resolvePosteriorWeightEntry(
        item.suggestedWeight ?? item.weight,
        item.evaluatedSamples,
        item.smoothedHitRatePct,
        item.isSampleSufficient,
        minSampleSufficient
      )
      directByStrategyId.set(item.strategyId.trim(), entry)
    } else if ('strategyLens' in item && item.strategyLens) {
      const entry = resolvePosteriorWeightEntry(
        item.suggestedWeight,
        item.evaluatedSamples,
        item.smoothedHitRatePct,
        item.isSampleSufficient,
        minSampleSufficient
      )
      byLens.set(item.strategyLens, entry)
    }
  }

  const weightsByStrategyId: Record<string, StrategyPosteriorWeightEntry> = {}

  // Expand lens-level Bayesian credibility buckets across all 22 built-in declarative strategies
  if (byLens.size > 0) {
    for (const strategyId of DECLARATIVE_STRATEGY_IDS) {
      const lens = DECLARATIVE_STRATEGY_LENS_MAP[strategyId]
      const lensEntry = byLens.get(lens)
      if (lensEntry) {
        weightsByStrategyId[strategyId] = { ...lensEntry }
      }
    }
  }

  // Apply explicit per-strategy calibration overrides directly
  for (const [strategyId, entry] of directByStrategyId.entries()) {
    weightsByStrategyId[strategyId] = { ...entry }
  }

  return weightsByStrategyId
}

function parseIsoTimestampMs(value: string | null | undefined): number | null {
  if (!value || typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00.000Z` : trimmed
  const ms = Date.parse(normalized)
  return Number.isFinite(ms) ? ms : null
}

function resolveLatestPriceForSignal(
  sig: DecisionSignalRecord,
  market: Market,
  latestPriceByKey: ReadonlyMap<string, number>
): number | null {
  const upperSymbol = sig.symbol.trim().toUpperCase()
  const identity = normalizeInstrumentIdentity({ symbol: sig.symbol, market })

  const candidateKeys: string[] = [
    identity.identityKey,
    `${market}:${identity.canonicalSymbol}`,
    `${market}:${upperSymbol}`
  ]
  if (sig.assetId && sig.assetId.trim().length > 0) {
    candidateKeys.push(sig.assetId.trim())
  }
  candidateKeys.push(identity.canonicalSymbol, upperSymbol)

  for (const key of candidateKeys) {
    const val = latestPriceByKey.get(key)
    if (val !== undefined && Number.isFinite(val) && val > 0) {
      return roundTo(val, 6)
    }
  }
  return null
}

/**
 * Reassesses all `active` decision signals against latest observed prices and time decay,
 * classifying each into `stop_breached`, `target_reached`, `stale_review`, `thesis_weakened`,
 * or `keep_active` with auditable localized reasons.
 */
export function reassessActiveSignalsPure(
  input: ReassessActiveSignalsInput
): SignalReassessmentItem[] {
  const locale: AppLocale = input.locale ?? getAppLocale()
  const isEn = locale === 'en'
  const staleAfterDays = Math.max(
    1,
    Number.isFinite(input.staleAfterDays) ? input.staleAfterDays! : 30
  )
  const nowIso = input.nowIso
  const nowDate = nowIso.slice(0, 10)
  const nowMs = parseIsoTimestampMs(nowIso)

  const items: SignalReassessmentItem[] = []

  for (const sig of input.signals) {
    if (!sig || sig.status !== 'active') continue

    const market: Market = sig.market ?? 'NON_STANDARD'
    const currentPrice = resolveLatestPriceForSignal(sig, market, input.latestPriceByKey)
    const entryPrice =
      sig.entryPriceScaled != null && Number.isFinite(sig.entryPriceScaled) && sig.entryPriceScaled > 0
        ? sig.entryPriceScaled / PRICE_SCALE
        : null
    const targetPrice =
      sig.targetPriceScaled != null && Number.isFinite(sig.targetPriceScaled) && sig.targetPriceScaled > 0
        ? sig.targetPriceScaled / PRICE_SCALE
        : null
    const stopLossPrice =
      sig.stopLossPriceScaled != null &&
      Number.isFinite(sig.stopLossPriceScaled) &&
      sig.stopLossPriceScaled > 0
        ? sig.stopLossPriceScaled / PRICE_SCALE
        : null

    const bearish = isBearishAction(sig.finalAction)
    const reasons: string[] = []

    let stopBreached = false
    let targetReached = false
    let staleReview = false
    let thesisWeakened = false

    // 1. Stop-loss check
    if (currentPrice !== null && stopLossPrice !== null) {
      const invertedBearishStop = bearish && entryPrice !== null && stopLossPrice > entryPrice + EPS
      if (invertedBearishStop) {
        if (currentPrice >= stopLossPrice - EPS) {
          stopBreached = true
          reasons.push(
            isEn
              ? `Current price ${roundTo(currentPrice, 4)} breached bearish stop-loss ${roundTo(stopLossPrice, 4)}.`
              : `最新价 ${roundTo(currentPrice, 4)} 已升破空头止损位 ${roundTo(stopLossPrice, 4)}。`
          )
        }
      } else if (currentPrice <= stopLossPrice + EPS) {
        stopBreached = true
        reasons.push(
          isEn
            ? `Current price ${roundTo(currentPrice, 4)} breached stop-loss ${roundTo(stopLossPrice, 4)}.`
            : `最新价 ${roundTo(currentPrice, 4)} 已跌破止损位 ${roundTo(stopLossPrice, 4)}。`
        )
      }
    }

    // 2. Target price check
    if (currentPrice !== null && targetPrice !== null) {
      const invertedBearishTarget = bearish && entryPrice !== null && targetPrice < entryPrice - EPS
      if (invertedBearishTarget) {
        if (currentPrice <= targetPrice + EPS) {
          targetReached = true
          reasons.push(
            isEn
              ? `Current price ${roundTo(currentPrice, 4)} reached bearish target ${roundTo(targetPrice, 4)}.`
              : `最新价 ${roundTo(currentPrice, 4)} 已触及空头目标位 ${roundTo(targetPrice, 4)}。`
          )
        }
      } else if (currentPrice >= targetPrice - EPS) {
        targetReached = true
        reasons.push(
          isEn
            ? `Current price ${roundTo(currentPrice, 4)} reached target price ${roundTo(targetPrice, 4)}.`
            : `最新价 ${roundTo(currentPrice, 4)} 已到达目标价 ${roundTo(targetPrice, 4)}。`
        )
      }
    }

    // 3. Expiration & staleness check
    const rawExpires = sig.expiresAtDate?.trim() ?? null
    if (rawExpires) {
      const expired =
        /^\d{4}-\d{2}-\d{2}$/.test(rawExpires) && /^\d{4}-\d{2}-\d{2}/.test(nowDate)
          ? nowDate > rawExpires
          : (() => {
              const expMs = parseIsoTimestampMs(rawExpires)
              return nowMs !== null && expMs !== null && nowMs > expMs
            })()
      if (expired) {
        staleReview = true
        reasons.push(
          isEn
            ? `Signal passed expiry date ${rawExpires}; schedule review.`
            : `信号已超过有效期 ${rawExpires}，建议复核或归档。`
        )
      }
    }

    const anchorMs = parseIsoTimestampMs(sig.entryDate) ?? parseIsoTimestampMs(sig.createdAt)
    if (nowMs !== null && anchorMs !== null) {
      const ageDays = (nowMs - anchorMs) / MS_PER_DAY
      if (ageDays > staleAfterDays + EPS) {
        staleReview = true
        const ageRounded = Math.floor(ageDays)
        reasons.push(
          isEn
            ? `Signal age (${ageRounded}d) exceeded stale threshold (${staleAfterDays}d).`
            : `信号持续天数（${ageRounded} 天）已超过复核阈值（${staleAfterDays} 天）。`
        )
      }
    }

    // 4. Significant adverse drift (> 12% adverse move from entry without stop-loss)
    if (currentPrice !== null && entryPrice !== null && stopLossPrice === null) {
      const signedDrift = (currentPrice - entryPrice) / entryPrice
      const adverseDrift = bearish ? signedDrift : -signedDrift
      if (adverseDrift > ADVERSE_DRIFT_THRESHOLD + EPS) {
        thesisWeakened = true
        const driftPct = roundTo(adverseDrift * 100, 2).toFixed(2)
        reasons.push(
          isEn
            ? `Adverse move of ${driftPct}% from entry (${roundTo(entryPrice, 4)}) without a configured stop-loss weakens thesis.`
            : `未设止损位且相对入场价（${roundTo(entryPrice, 4)}）反向偏离 ${driftPct}%（超 12% 阈值），逻辑明显弱化。`
        )
      }
    }

    // Determine canonical priority status
    let recommendedStatus: SignalReassessmentRecommendedStatus = 'keep_active'
    if (stopBreached) {
      recommendedStatus = 'stop_breached'
    } else if (targetReached) {
      recommendedStatus = 'target_reached'
    } else if (staleReview) {
      recommendedStatus = 'stale_review'
    } else if (thesisWeakened) {
      recommendedStatus = 'thesis_weakened'
    } else {
      recommendedStatus = 'keep_active'
      if (currentPrice === null) {
        reasons.push(
          isEn
            ? 'Latest market price unavailable; keeping signal active pending fresh quote.'
            : '暂无最新行情价，跳过价位触发检查并暂维持活跃状态。'
        )
      } else {
        reasons.push(
          isEn
            ? `Current price ${roundTo(currentPrice, 4)} remains within active thesis guardrails.`
            : `最新价 ${roundTo(currentPrice, 4)} 仍处于当前逻辑有效区间内，维持活跃观察。`
        )
      }
    }

    items.push({
      signalId: sig.id,
      symbol: sig.symbol,
      market,
      previousAction: sig.finalAction,
      recommendedStatus,
      reasons,
      currentPrice,
      evaluatedAt: nowIso
    })
  }

  return items
}
