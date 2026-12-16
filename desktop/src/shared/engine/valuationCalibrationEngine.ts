// Real Full-Portfolio Fund Valuation & Anti-Lookahead Calibration Engine (Round 5 Batch 1).
//
// HARD TRUTHFULNESS INVARIANTS:
// 1. ZERO artificial caps on held funds or metadata lookups; aggregates cross-account shares cleanly.
// 2. NEVER fabricates valuations, NEVER substitutes default NDX proxies for unknown funds,
//    and NEVER falls back to hardcoded FX rates (e.g. 7.25) or hardcoded FX deltas (e.g. 12 bps).
// 3. Missing official NAV, missing live constituent/proxy quotes, or missing cross-currency FX
//    strictly degrades to `dataQuality: 'UNAVAILABLE'` with structured bilingual reason codes.
// 4. Residual calibration pairs ONLY real persisted pre-NAV estimates with later official NAVs
//    (`snapshot.observedAt < official.publishedAt` — strict anti-lookahead) and requires
//    >= 10 confirmed samples per `(fundCode, shareClass)` before enabling calibration.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type { CurrencyCode, Market } from '../types/domain'
import {
  BPS_SCALE_BIGINT,
  FX_SCALE,
  FX_SCALE_BIGINT,
  PRICE_SCALE_BIGINT,
  QTY_SCALE_BIGINT,
  convertMinorCurrency,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber
} from './money'
import {
  combineDataQuality,
  createCredibilityMetadata,
  createUnavailableCredibility,
  type DataCredibilityMetadata,
  type DataQualityLevel
} from './dataCredibility'
import type { QdiiEstimateSession } from './qdiiEstimator'

export const VALUATION_MODEL_VERSION = 'gildstep-val-v2' as const
export const MIN_CALIBRATION_CONFIRMED_SAMPLES = 10 as const
export const MAX_CALIBRATION_BIAS_SHIFT_BPS = 150 as const

// ============================================================================
// 1. Real Multi-Account Fund Share Aggregation
// ============================================================================

export interface AccountFundHoldingInput {
  accountId: string
  accountName?: string | null
  assetId: string
  fundCode: string
  fundName: string
  shareClass?: string | null
  market?: Market | null
  currency: CurrencyCode
  /** Held units scaled by QTY_SCALE (1e8). */
  quantityScaled: number
  /** Optional cost basis in fund native currency minor units. */
  costBasisNativeMinor?: number | null
  /** Optional latest official NAV scaled by PRICE_SCALE (1e6). */
  officialNavScaled?: number | null
  /** Optional official NAV trade date YYYY-MM-DD. */
  officialNavDate?: string | null
}

export interface AggregatedAccountSlice {
  accountId: string
  accountName: string | null
  assetId: string
  quantityScaled: number
  costBasisNativeMinor: number | null
}

export interface AggregatedFundHolding {
  aggregationKey: string
  fundCode: string
  fundName: string
  shareClass: string
  market: Market | null
  currency: CurrencyCode
  totalQuantityScaled: number
  totalCostBasisNativeMinor: number | null
  officialNavScaled: number | null
  officialNavDate: string | null
  accountIds: string[]
  accountSlices: AggregatedAccountSlice[]
}

function normalizeShareClass(raw?: string | null): string {
  const clean = raw?.trim().toUpperCase()
  return clean && clean.length > 0 ? clean : 'DEFAULT'
}

/**
 * Aggregates fund holdings across ALL user accounts by `(fundCode, shareClass, currency)`
 * using exact BigInt quantity & cost-basis summation with ZERO holding caps.
 */
export function aggregateFundHoldingsAcrossAccounts(
  holdings: readonly AccountFundHoldingInput[]
): AggregatedFundHolding[] {
  interface Bucket {
    aggregationKey: string
    fundCode: string
    fundName: string
    shareClass: string
    market: Market | null
    currency: CurrencyCode
    totalQtyBig: bigint
    totalCostBig: bigint
    hasAllCostBasis: boolean
    officialNavScaled: number | null
    officialNavDate: string | null
    accountIds: Set<string>
    accountSlices: AggregatedAccountSlice[]
  }

  const map = new Map<string, Bucket>()

  for (const h of holdings) {
    const code = h.fundCode.trim().toUpperCase()
    if (!code) continue
    if (!Number.isSafeInteger(h.quantityScaled) || h.quantityScaled <= 0) continue

    const shareClass = normalizeShareClass(h.shareClass)
    const key = `${code}:${shareClass}:${h.currency}`
    let bucket = map.get(key)
    if (!bucket) {
      bucket = {
        aggregationKey: key,
        fundCode: code,
        fundName: h.fundName.trim() || code,
        shareClass,
        market: h.market ?? null,
        currency: h.currency,
        totalQtyBig: 0n,
        totalCostBig: 0n,
        hasAllCostBasis: true,
        officialNavScaled: null,
        officialNavDate: null,
        accountIds: new Set<string>(),
        accountSlices: []
      }
      map.set(key, bucket)
    }

    bucket.totalQtyBig += BigInt(h.quantityScaled)
    if (
      typeof h.costBasisNativeMinor === 'number' &&
      Number.isSafeInteger(h.costBasisNativeMinor) &&
      h.costBasisNativeMinor >= 0
    ) {
      bucket.totalCostBig += BigInt(h.costBasisNativeMinor)
    } else {
      bucket.hasAllCostBasis = false
    }

    if (
      typeof h.officialNavScaled === 'number' &&
      Number.isSafeInteger(h.officialNavScaled) &&
      h.officialNavScaled > 0
    ) {
      const nextDate = h.officialNavDate?.trim() || null
      if (
        bucket.officialNavScaled === null ||
        (nextDate && (!bucket.officialNavDate || nextDate > bucket.officialNavDate))
      ) {
        bucket.officialNavScaled = h.officialNavScaled
        bucket.officialNavDate = nextDate
      }
    }

    bucket.accountIds.add(h.accountId)
    bucket.accountSlices.push({
      accountId: h.accountId,
      accountName: h.accountName?.trim() || null,
      assetId: h.assetId,
      quantityScaled: h.quantityScaled,
      costBasisNativeMinor:
        typeof h.costBasisNativeMinor === 'number' && Number.isSafeInteger(h.costBasisNativeMinor)
          ? h.costBasisNativeMinor
          : null
    })
  }

  return Array.from(map.values())
    .map((b) => ({
      aggregationKey: b.aggregationKey,
      fundCode: b.fundCode,
      fundName: b.fundName,
      shareClass: b.shareClass,
      market: b.market,
      currency: b.currency,
      totalQuantityScaled: toSafeNumber(b.totalQtyBig, 'val.totalQuantityScaled'),
      totalCostBasisNativeMinor: b.hasAllCostBasis
        ? toSafeNumber(b.totalCostBig, 'val.totalCostBasisNativeMinor')
        : null,
      officialNavScaled: b.officialNavScaled,
      officialNavDate: b.officialNavDate,
      accountIds: Array.from(b.accountIds).sort(),
      accountSlices: b.accountSlices
    }))
    .sort((a, b) => a.aggregationKey.localeCompare(b.aggregationKey))
}

// ============================================================================
// 2. Real Official NAV + Basket + Live Quote + Real FX Valuation
// ============================================================================

export interface FundBasketConstituentInput {
  symbol: string
  name?: string
  weightBps: number
  /** Real observed percentage change in bps (`null`/`undefined` if live quote unavailable). */
  liveChangeBps?: number | null
  quoteQuality?: DataQualityLevel
}

export interface ExplicitFundProxyInput {
  proxySymbol: string
  /** Real observed proxy percentage change in bps (must be explicitly fetched for this fund). */
  liveChangeBps: number
  quoteQuality?: DataQualityLevel
}

export interface RealFxContextInput {
  fxPair: string
  /** Real live/effective FX rate (baseCurrency per 1 fundCurrency) scaled by FX_SCALE (1e6). */
  fxToBaseMicros: number
  /** Real observed FX move in bps since prior official NAV valuation point. */
  fxChangeBps: number
  observedAt?: string | null
  source?: string
  dataQuality?: DataQualityLevel
}

export interface ComputeRealFundValuationInput {
  holding: AggregatedFundHolding
  baseCurrency: CurrencyCode
  session: QdiiEstimateSession
  effectiveDate: string
  observedAt: string
  fetchedAt?: string
  /** Disclosed Top-10 holdings with their real live quote moves (if available). */
  basketConstituents?: readonly FundBasketConstituentInput[]
  disclosureDate?: string | null
  /** Explicit fund-specific benchmark proxy (NEVER defaulted to NDX for unknown funds!). */
  explicitProxy?: ExplicitFundProxyInput | null
  /** Required whenever `holding.currency !== baseCurrency` (ZERO hardcoded FX fallback!). */
  fxContext?: RealFxContextInput | null
  /** Optional confirmed calibration result (ONLY applied when `eligibleForCalibration === true`). */
  calibration?: CalibrationEvaluationResult | null
  applyCalibration?: boolean
  officialNavPublishedForToday?: boolean
  officialTodayChangeBps?: number | null
}

export interface RealFundValuationCard {
  readonly isOfficialNav: false
  readonly quoteKind: 'reference_estimate'
  fundCode: string
  fundName: string
  shareClass: string
  currency: CurrencyCode
  baseCurrency: CurrencyCode
  isUsdShare: boolean
  accountCount: number
  totalQuantityScaled: number
  session: QdiiEstimateSession
  officialNavScaled: number | null
  officialNavDate: string | null
  officialNavStatus: 'pending' | 'updated'
  officialTodayChangeBps: number | null
  rawEstimatedChangeBps: number | null
  calibrationShiftBps: number
  isCalibratedReference: boolean
  estimatedChangeBps: number | null
  estimatedNavScaled: number | null
  priorValueBaseMinor: number | null
  estimatedValueBaseMinor: number | null
  estimatedPnlBaseMinor: number | null
  coverageBps: number
  usedExplicitProxy: boolean
  fxPair: string | null
  fxToBaseMicros: number | null
  fxChangeBps: number | null
  disclosureDate: string | null
  credibility: DataCredibilityMetadata
}

function makeUnavailableCard(
  input: ComputeRealFundValuationInput,
  reasonCode: string,
  reasonZh: string,
  reasonEn: string,
  coverageBps = 0
): RealFundValuationCard {
  const { holding, baseCurrency } = input
  return {
    isOfficialNav: false,
    quoteKind: 'reference_estimate',
    fundCode: holding.fundCode,
    fundName: holding.fundName,
    shareClass: holding.shareClass,
    currency: holding.currency,
    baseCurrency,
    isUsdShare: holding.currency === 'USD',
    accountCount: holding.accountIds.length,
    totalQuantityScaled: holding.totalQuantityScaled,
    session: input.session,
    officialNavScaled: holding.officialNavScaled,
    officialNavDate: holding.officialNavDate,
    officialNavStatus: input.officialNavPublishedForToday ? 'updated' : 'pending',
    officialTodayChangeBps:
      typeof input.officialTodayChangeBps === 'number' && Number.isFinite(input.officialTodayChangeBps)
        ? Math.trunc(input.officialTodayChangeBps)
        : null,
    rawEstimatedChangeBps: null,
    calibrationShiftBps: 0,
    isCalibratedReference: false,
    estimatedChangeBps: null,
    estimatedNavScaled: null,
    priorValueBaseMinor: null,
    estimatedValueBaseMinor: null,
    estimatedPnlBaseMinor: null,
    coverageBps,
    usedExplicitProxy: false,
    fxPair: input.fxContext?.fxPair ?? null,
    fxToBaseMicros:
      input.fxContext && Number.isSafeInteger(input.fxContext.fxToBaseMicros) && input.fxContext.fxToBaseMicros > 0
        ? input.fxContext.fxToBaseMicros
        : null,
    fxChangeBps:
      input.fxContext && Number.isFinite(input.fxContext.fxChangeBps)
        ? Math.trunc(input.fxContext.fxChangeBps)
        : null,
    disclosureDate: input.disclosureDate ?? null,
    credibility: createUnavailableCredibility({
      source: 'gildstep_valuation_engine',
      reasonCode,
      reasonZh,
      reasonEn,
      fetchedAt: input.fetchedAt ?? input.observedAt,
      effectiveDate: input.effectiveDate,
      currency: baseCurrency,
      methodology: 'weighted_basket_plus_real_fx',
      modelVersion: VALUATION_MODEL_VERSION
    })
  }
}

/**
 * Computes an honest, real-input-only fund reference valuation for an aggregated holding.
 * Strictly refuses to fabricate valuations when official NAV, live quotes, or cross-currency FX are missing.
 */
export function computeRealFundValuation(
  input: ComputeRealFundValuationInput
): RealFundValuationCard {
  const { holding, baseCurrency } = input

  // 1. Official NAV is mandatory
  if (
    holding.officialNavScaled === null ||
    !Number.isSafeInteger(holding.officialNavScaled) ||
    holding.officialNavScaled <= 0
  ) {
    return makeUnavailableCard(
      input,
      'MISSING_OFFICIAL_NAV',
      '缺少该基金最新官方净值，暂无法计算参考估值',
      'Latest official NAV is unavailable; cannot compute reference valuation.'
    )
  }

  // 2. Cross-currency FX is mandatory when fund currency !== portfolio baseCurrency (ZERO hardcoded fallback!)
  const needsFx = holding.currency !== baseCurrency
  let fxToBaseMicros = FX_SCALE
  let fxChangeBps = 0
  let fxPair: string | null = null
  const componentQualities: DataQualityLevel[] = []

  if (needsFx) {
    if (
      !input.fxContext ||
      !Number.isSafeInteger(input.fxContext.fxToBaseMicros) ||
      input.fxContext.fxToBaseMicros <= 0 ||
      !Number.isFinite(input.fxContext.fxChangeBps)
    ) {
      return makeUnavailableCard(
        input,
        'MISSING_FX_RATE',
        `缺少 ${holding.currency}/${baseCurrency} 实时汇率，已拒绝使用硬编码兜底汇率`,
        `Real-time ${holding.currency}/${baseCurrency} FX rate is unavailable; refusing hardcoded fallback.`
      )
    }
    fxToBaseMicros = input.fxContext.fxToBaseMicros
    fxChangeBps = Math.trunc(input.fxContext.fxChangeBps)
    fxPair = input.fxContext.fxPair.trim() || `${holding.currency}/${baseCurrency}`
    componentQualities.push(input.fxContext.dataQuality ?? 'REALTIME_ESTIMATE')
  } else if (input.fxContext && Number.isFinite(input.fxContext.fxChangeBps)) {
    // Same-currency QDII fund investing in overseas assets (e.g. CNY fund tracking USD assets)
    fxChangeBps = Math.trunc(input.fxContext.fxChangeBps)
    fxPair = input.fxContext.fxPair.trim() || null
    if (input.fxContext.dataQuality) componentQualities.push(input.fxContext.dataQuality)
  }

  // 3. Basket constituents with real live quotes
  let coveredWeightBig = 0n
  let weightedMoveBig = 0n
  let disclosedWeightTotalBig = 0n

  for (const c of input.basketConstituents ?? []) {
    const w = Math.max(0, Math.trunc(c.weightBps))
    if (w <= 0) continue
    disclosedWeightTotalBig += BigInt(w)
    if (
      c.liveChangeBps !== undefined &&
      c.liveChangeBps !== null &&
      Number.isFinite(c.liveChangeBps) &&
      c.quoteQuality !== 'UNAVAILABLE'
    ) {
      coveredWeightBig += BigInt(w)
      weightedMoveBig += BigInt(w) * BigInt(Math.trunc(c.liveChangeBps))
      componentQualities.push(c.quoteQuality ?? 'REALTIME_ESTIMATE')
    }
  }

  const hasValidProxy =
    input.explicitProxy !== undefined &&
    input.explicitProxy !== null &&
    Number.isFinite(input.explicitProxy.liveChangeBps) &&
    input.explicitProxy.quoteQuality !== 'UNAVAILABLE'

  if (coveredWeightBig === 0n && !hasValidProxy) {
    return makeUnavailableCard(
      input,
      'MISSING_LIVE_QUOTES',
      '缺少持仓成分股实时行情及显式跟踪基准报价，暂无法估算',
      'Live constituent quotes and explicit benchmark proxy are unavailable.'
    )
  }

  const cappedCoveredBig = coveredWeightBig > BPS_SCALE_BIGINT ? BPS_SCALE_BIGINT : coveredWeightBig
  const coverageBps = toSafeNumber(cappedCoveredBig, 'val.coverageBps')
  let assetChangeBpsBig = 0n
  let usedExplicitProxy = false

  if (coveredWeightBig > 0n) {
    if (hasValidProxy && cappedCoveredBig < BPS_SCALE_BIGINT) {
      const uncoveredBig = BPS_SCALE_BIGINT - cappedCoveredBig
      const normalizedCovered =
        coveredWeightBig > BPS_SCALE_BIGINT
          ? mulDivHalfEven(weightedMoveBig, BPS_SCALE_BIGINT, coveredWeightBig)
          : weightedMoveBig
      const proxyBig = BigInt(Math.trunc(input.explicitProxy!.liveChangeBps))
      assetChangeBpsBig = mulDivHalfEven(
        normalizedCovered + uncoveredBig * proxyBig,
        1n,
        BPS_SCALE_BIGINT
      )
      usedExplicitProxy = true
      componentQualities.push(input.explicitProxy!.quoteQuality ?? 'REALTIME_ESTIMATE')
    } else {
      assetChangeBpsBig = mulDivHalfEven(weightedMoveBig, 1n, coveredWeightBig)
    }
  } else if (hasValidProxy) {
    assetChangeBpsBig = BigInt(Math.trunc(input.explicitProxy!.liveChangeBps))
    usedExplicitProxy = true
    componentQualities.push(input.explicitProxy!.quoteQuality ?? 'REALTIME_ESTIMATE')
  }

  // Compound equity return & FX change: (1 + r_eq) * (1 + r_fx) - 1
  const fxDeltaBig = BigInt(fxChangeBps)
  const rawCombinedBig =
    mulDivHalfEven((BPS_SCALE_BIGINT + assetChangeBpsBig) * (BPS_SCALE_BIGINT + fxDeltaBig), 1n, BPS_SCALE_BIGINT) -
    BPS_SCALE_BIGINT
  const rawEstimatedChangeBps = toSafeNumber(rawCombinedBig, 'val.rawEstimatedChangeBps')

  // Apply real calibration shift ONLY when explicitly requested AND calibration passed >= 10 confirmed samples gate!
  const canCalibrate =
    input.applyCalibration === true &&
    input.calibration != null &&
    input.calibration.eligibleForCalibration === true
  const calibrationShiftBps = canCalibrate ? input.calibration!.recommendedShiftBps : 0
  const estimatedChangeBps = rawEstimatedChangeBps + calibrationShiftBps

  const prevNavBig = BigInt(holding.officialNavScaled)
  const estNavRaw = mulDivHalfEven(
    prevNavBig,
    BPS_SCALE_BIGINT + BigInt(estimatedChangeBps),
    BPS_SCALE_BIGINT
  )
  const estNavBig = estNavRaw > 0n ? estNavRaw : 0n
  const estimatedNavScaled = toSafeNumber(estNavBig, 'val.estimatedNavScaled')

  const qtyBig = BigInt(holding.totalQuantityScaled)
  const nativeMinorFactor = BigInt(currencyMinorFactor(holding.currency))
  const priorValueNativeMinor = toSafeNumber(
    mulDivHalfEven(qtyBig * prevNavBig, nativeMinorFactor, QTY_SCALE_BIGINT * PRICE_SCALE_BIGINT),
    'val.priorValueNativeMinor'
  )
  const estValueNativeMinor = toSafeNumber(
    mulDivHalfEven(qtyBig * estNavBig, nativeMinorFactor, QTY_SCALE_BIGINT * PRICE_SCALE_BIGINT),
    'val.estValueNativeMinor'
  )

  const priorValueBaseMinor = needsFx
    ? convertMinorCurrency(priorValueNativeMinor, holding.currency, baseCurrency, fxToBaseMicros)
    : priorValueNativeMinor
  const estimatedValueBaseMinor = needsFx
    ? convertMinorCurrency(estValueNativeMinor, holding.currency, baseCurrency, fxToBaseMicros)
    : estValueNativeMinor
  const estimatedPnlBaseMinor = estimatedValueBaseMinor - priorValueBaseMinor

  let dataQuality = combineDataQuality(componentQualities)
  if (dataQuality === 'CONFIRMED') dataQuality = 'REALTIME_ESTIMATE'
  if (disclosedWeightTotalBig > 0n && coveredWeightBig < disclosedWeightTotalBig && !usedExplicitProxy) {
    dataQuality = 'PARTIAL'
  }

  return {
    isOfficialNav: false,
    quoteKind: 'reference_estimate',
    fundCode: holding.fundCode,
    fundName: holding.fundName,
    shareClass: holding.shareClass,
    currency: holding.currency,
    baseCurrency,
    isUsdShare: holding.currency === 'USD',
    accountCount: holding.accountIds.length,
    totalQuantityScaled: holding.totalQuantityScaled,
    session: input.session,
    officialNavScaled: holding.officialNavScaled,
    officialNavDate: holding.officialNavDate,
    officialNavStatus: input.officialNavPublishedForToday ? 'updated' : 'pending',
    officialTodayChangeBps:
      typeof input.officialTodayChangeBps === 'number' && Number.isFinite(input.officialTodayChangeBps)
        ? Math.trunc(input.officialTodayChangeBps)
        : null,
    rawEstimatedChangeBps,
    calibrationShiftBps,
    isCalibratedReference: canCalibrate,
    estimatedChangeBps,
    estimatedNavScaled,
    priorValueBaseMinor,
    estimatedValueBaseMinor,
    estimatedPnlBaseMinor,
    coverageBps,
    usedExplicitProxy,
    fxPair,
    fxToBaseMicros: needsFx ? fxToBaseMicros : null,
    fxChangeBps,
    disclosureDate: input.disclosureDate ?? null,
    credibility: createCredibilityMetadata({
      source: usedExplicitProxy ? 'gildstep_basket_plus_proxy' : 'gildstep_basket_live',
      observedAt: input.observedAt,
      fetchedAt: input.fetchedAt ?? input.observedAt,
      effectiveDate: input.effectiveDate,
      firstAvailableAt: input.observedAt,
      dataQuality,
      coverageBps,
      currency: baseCurrency,
      methodology: usedExplicitProxy ? 'weighted_basket_plus_explicit_proxy_fx' : 'weighted_basket_live_fx',
      modelVersion: VALUATION_MODEL_VERSION
    })
  }
}

export interface RealPortfolioValuationSummary {
  readonly isOfficialNav: false
  readonly quoteKind: 'reference_estimate'
  baseCurrency: CurrencyCode
  totalFundCount: number
  estimableFundCount: number
  unavailableFundCount: number
  usdShareFundCount: number
  totalPriorValueBaseMinor: number
  totalEstimatedValueBaseMinor: number
  totalEstimatedPnlBaseMinor: number
  totalEstimatedChangeBps: number | null
  credibility: DataCredibilityMetadata
  cards: RealFundValuationCard[]
}

export function computeRealPortfolioValuationSummary(
  cards: readonly RealFundValuationCard[],
  baseCurrency: CurrencyCode,
  effectiveDate: string,
  fetchedAt: string
): RealPortfolioValuationSummary {
  if (cards.length === 0) {
    return {
      isOfficialNav: false,
      quoteKind: 'reference_estimate',
      baseCurrency,
      totalFundCount: 0,
      estimableFundCount: 0,
      unavailableFundCount: 0,
      usdShareFundCount: 0,
      totalPriorValueBaseMinor: 0,
      totalEstimatedValueBaseMinor: 0,
      totalEstimatedPnlBaseMinor: 0,
      totalEstimatedChangeBps: null,
      credibility: createUnavailableCredibility({
        source: 'gildstep_valuation_engine',
        reasonCode: 'NO_HELD_FUNDS',
        reasonZh: '当前暂无持仓基金，无参考估值可展示',
        reasonEn: 'No fund holdings found; no reference valuation to display.',
        fetchedAt,
        effectiveDate,
        currency: baseCurrency,
        modelVersion: VALUATION_MODEL_VERSION
      }),
      cards: []
    }
  }

  let priorSumBig = 0n
  let estSumBig = 0n
  let pnlSumBig = 0n
  let estimableFundCount = 0
  let unavailableFundCount = 0
  let usdShareFundCount = 0
  const qualities: DataQualityLevel[] = []

  for (const card of cards) {
    if (card.isUsdShare) usdShareFundCount += 1
    qualities.push(card.credibility.dataQuality)
    if (
      card.credibility.dataQuality === 'UNAVAILABLE' ||
      card.priorValueBaseMinor === null ||
      card.estimatedValueBaseMinor === null ||
      card.estimatedPnlBaseMinor === null
    ) {
      unavailableFundCount += 1
      continue
    }
    estimableFundCount += 1
    priorSumBig += BigInt(card.priorValueBaseMinor)
    estSumBig += BigInt(card.estimatedValueBaseMinor)
    pnlSumBig += BigInt(card.estimatedPnlBaseMinor)
  }

  const totalEstimatedChangeBps =
    priorSumBig > 0n
      ? toSafeNumber(mulDivHalfEven(pnlSumBig, BPS_SCALE_BIGINT, priorSumBig), 'val.portfolioChangeBps')
      : null

  const combinedQuality = combineDataQuality(qualities)
  return {
    isOfficialNav: false,
    quoteKind: 'reference_estimate',
    baseCurrency,
    totalFundCount: cards.length,
    estimableFundCount,
    unavailableFundCount,
    usdShareFundCount,
    totalPriorValueBaseMinor: toSafeNumber(priorSumBig, 'val.portfolioPrior'),
    totalEstimatedValueBaseMinor: toSafeNumber(estSumBig, 'val.portfolioEst'),
    totalEstimatedPnlBaseMinor: toSafeNumber(pnlSumBig, 'val.portfolioPnl'),
    totalEstimatedChangeBps,
    credibility: createCredibilityMetadata({
      source: 'gildstep_valuation_engine',
      fetchedAt,
      effectiveDate,
      dataQuality: combinedQuality,
      currency: baseCurrency,
      methodology: 'aggregated_multi_account_real_valuation',
      modelVersion: VALUATION_MODEL_VERSION,
      unavailableReasonCode:
        unavailableFundCount > 0 ? 'SOME_OR_ALL_FUNDS_UNAVAILABLE' : null,
      unavailableReasonZh:
        unavailableFundCount > 0
          ? `共 ${unavailableFundCount} 只持仓基金缺少实时行情、官方净值或汇率，未计入合计`
          : null,
      unavailableReasonEn:
        unavailableFundCount > 0
          ? `${unavailableFundCount} held fund(s) lacked live quotes, official NAV, or FX and were excluded from totals.`
          : null
    }),
    cards: [...cards]
  }
}

// ============================================================================
// 3. Anti-Lookahead Model-vs-Official NAV Residual Pairing & Calibration
// ============================================================================

export interface PersistedEstimateSnapshotInput {
  id: string
  fundCode: string
  shareClass?: string | null
  tradeDate: string // YYYY-MM-DD
  session: QdiiEstimateSession
  /** Strictly pre-NAV UTC ISO timestamp when this estimate was frozen. */
  observedAt: string
  estimatedChangeBps: number
  modelVersion?: string
}

export interface ConfirmedOfficialNavChangeInput {
  fundCode: string
  shareClass?: string | null
  tradeDate: string // YYYY-MM-DD
  /** UTC ISO timestamp when official NAV was actually published (anti-lookahead check!). */
  publishedAt: string
  officialChangeBps: number
}

export interface PairedValuationResidual {
  fundCode: string
  shareClass: string
  tradeDate: string
  session: QdiiEstimateSession
  estimateObservedAt: string
  officialPublishedAt: string
  estimatedChangeBps: number
  officialChangeBps: number
  /** Signed residual: estimatedChangeBps - officialChangeBps */
  residualBps: number
  absResidualBps: number
}

export interface ResidualPairingResult {
  pairs: PairedValuationResidual[]
  /** Count of candidate estimates rejected because observedAt >= official publishedAt (lookahead guard). */
  rejectedLookaheadCount: number
}

/**
 * Strictly pairs real persisted pre-NAV model estimates against confirmed official NAV changes
 * for matching `(fundCode, shareClass, tradeDate)`.
 *
 * ANTI-LOOKAHEAD GUARANTEE:
 * Rejects any snapshot whose `observedAt >= official.publishedAt`, guaranteeing future official NAV
 * can NEVER retroactively pollute past estimates or inflate calibration accuracy.
 */
export function pairEstimateVsOfficialResiduals(
  snapshots: readonly PersistedEstimateSnapshotInput[],
  officialChanges: readonly ConfirmedOfficialNavChangeInput[]
): ResidualPairingResult {
  const officialByKey = new Map<string, ConfirmedOfficialNavChangeInput>()
  for (const off of officialChanges) {
    const code = off.fundCode.trim().toUpperCase()
    const sc = normalizeShareClass(off.shareClass)
    const dt = off.tradeDate.trim().slice(0, 10)
    if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(dt) || !Number.isFinite(off.officialChangeBps)) continue
    const pubMs = Date.parse(off.publishedAt)
    if (Number.isNaN(pubMs)) continue
    officialByKey.set(`${code}:${sc}:${dt}`, { ...off, fundCode: code, shareClass: sc, tradeDate: dt })
  }

  // Keep the latest valid pre-NAV estimate per (fundCode, shareClass, tradeDate)
  const bestSnapByKey = new Map<string, { snap: PersistedEstimateSnapshotInput; obsMs: number }>()
  let rejectedLookaheadCount = 0

  for (const snap of snapshots) {
    const code = snap.fundCode.trim().toUpperCase()
    const sc = normalizeShareClass(snap.shareClass)
    const dt = snap.tradeDate.trim().slice(0, 10)
    if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(dt) || !Number.isFinite(snap.estimatedChangeBps)) continue

    const key = `${code}:${sc}:${dt}`
    const official = officialByKey.get(key)
    if (!official) continue

    const obsMs = Date.parse(snap.observedAt)
    const pubMs = Date.parse(official.publishedAt)
    if (Number.isNaN(obsMs) || Number.isNaN(pubMs)) continue

    // Strict anti-lookahead gate: estimate MUST be observed strictly BEFORE official NAV publication!
    if (obsMs >= pubMs) {
      rejectedLookaheadCount += 1
      continue
    }

    const prev = bestSnapByKey.get(key)
    if (!prev || obsMs > prev.obsMs) {
      bestSnapByKey.set(key, { snap: { ...snap, fundCode: code, shareClass: sc, tradeDate: dt }, obsMs })
    }
  }

  const pairs: PairedValuationResidual[] = []
  for (const [key, entry] of bestSnapByKey.entries()) {
    const official = officialByKey.get(key)!
    const est = Math.trunc(entry.snap.estimatedChangeBps)
    const off = Math.trunc(official.officialChangeBps)
    const residualBps = est - off
    pairs.push({
      fundCode: entry.snap.fundCode,
      shareClass: entry.snap.shareClass ?? 'DEFAULT',
      tradeDate: entry.snap.tradeDate,
      session: entry.snap.session,
      estimateObservedAt: entry.snap.observedAt,
      officialPublishedAt: official.publishedAt,
      estimatedChangeBps: est,
      officialChangeBps: off,
      residualBps,
      absResidualBps: Math.abs(residualBps)
    })
  }

  pairs.sort((a, b) =>
    a.tradeDate === b.tradeDate
      ? a.fundCode.localeCompare(b.fundCode)
      : b.tradeDate.localeCompare(a.tradeDate)
  )

  return { pairs, rejectedLookaheadCount }
}

export interface CalibrationEvaluationOptions {
  minConfirmedSamples?: number
  maxBiasShiftBps?: number
}

export interface CalibrationEvaluationResult {
  fundCode: string
  shareClass: string
  sampleCount: number
  minSamplesRequired: number
  eligibleForCalibration: boolean
  signedBiasBps: number | null
  maeBps: number | null
  maxAbsErrorBps: number | null
  within50BpsHitRatePct: number | null
  /** Mean absolute error over the most recent 20 confirmed trade dates (null if < 1 sample). */
  mae20dBps: number | null
  /** Mean absolute error over the most recent 60 confirmed trade dates (null if < 1 sample). */
  mae60dBps: number | null
  /** Error trend: 'improving' | 'stable' | 'worsening' | 'insufficient_data' */
  errorTrend: 'improving' | 'stable' | 'worsening' | 'insufficient_data'
  /** Recommended shift (-signedBiasBps capped within ±maxBiasShiftBps) when eligible, else 0. */
  recommendedShiftBps: number
  diagnosticSummaryZh: string
  diagnosticSummaryEn: string
  dataQuality: DataQualityLevel
}

function computeWindowMaeBps(sortedDescPairs: readonly PairedValuationResidual[], limit: number): number | null {
  const slice = sortedDescPairs.slice(0, limit)
  if (slice.length === 0) return null
  let sumBig = 0n
  for (const p of slice) sumBig += BigInt(p.absResidualBps)
  return toSafeNumber(mulDivHalfEven(sumBig, 1n, BigInt(slice.length)), 'cal.windowMaeBps')
}

/**
 * Evaluates a fund+shareClass's real confirmed estimate-vs-official residual history.
 * Strictly requires `>= 10` confirmed paired samples before marking `eligibleForCalibration = true`.
 */
export function evaluateCalibrationModel(
  fundCode: string,
  shareClass: string | null | undefined,
  pairs: readonly PairedValuationResidual[],
  options: CalibrationEvaluationOptions = {}
): CalibrationEvaluationResult {
  const code = fundCode.trim().toUpperCase()
  const sc = normalizeShareClass(shareClass)
  const minSamplesRequired = Math.max(
    MIN_CALIBRATION_CONFIRMED_SAMPLES,
    Math.trunc(options.minConfirmedSamples ?? MIN_CALIBRATION_CONFIRMED_SAMPLES)
  )
  const maxBiasShiftBps = Math.min(
    MAX_CALIBRATION_BIAS_SHIFT_BPS,
    Math.max(0, Math.trunc(options.maxBiasShiftBps ?? MAX_CALIBRATION_BIAS_SHIFT_BPS))
  )

  const filtered = pairs
    .filter((p) => p.fundCode.trim().toUpperCase() === code && normalizeShareClass(p.shareClass) === sc)
    .sort((a, b) => b.tradeDate.localeCompare(a.tradeDate))

  const sampleCount = filtered.length
  if (sampleCount === 0) {
    return {
      fundCode: code,
      shareClass: sc,
      sampleCount: 0,
      minSamplesRequired,
      eligibleForCalibration: false,
      signedBiasBps: null,
      maeBps: null,
      maxAbsErrorBps: null,
      within50BpsHitRatePct: null,
      mae20dBps: null,
      mae60dBps: null,
      errorTrend: 'insufficient_data',
      recommendedShiftBps: 0,
      diagnosticSummaryZh: `尚无已确认的估值与官方净值对照样本（需至少 ${minSamplesRequired} 个交易日样本后方可启用偏差校准）。`,
      diagnosticSummaryEn: `No confirmed estimate-vs-official NAV samples yet (requires at least ${minSamplesRequired} trading-day samples to enable calibration).`,
      dataQuality: 'UNAVAILABLE'
    }
  }

  let sumSignedBig = 0n
  let sumAbsBig = 0n
  let maxAbs = 0
  let within50 = 0
  for (const p of filtered) {
    sumSignedBig += BigInt(p.residualBps)
    sumAbsBig += BigInt(p.absResidualBps)
    if (p.absResidualBps > maxAbs) maxAbs = p.absResidualBps
    if (p.absResidualBps <= 50) within50 += 1
  }

  const countBig = BigInt(sampleCount)
  const signedBiasBps = toSafeNumber(mulDivHalfEven(sumSignedBig, 1n, countBig), 'cal.signedBiasBps')
  const maeBps = toSafeNumber(mulDivHalfEven(sumAbsBig, 1n, countBig), 'cal.maeBps')
  const hitBps = toSafeNumber(mulDivHalfEven(BigInt(within50), BPS_SCALE_BIGINT, countBig), 'cal.hitRateBps')
  const within50BpsHitRatePct = Math.round(hitBps) / 100

  const mae20dBps = computeWindowMaeBps(filtered, 20)
  const mae60dBps = computeWindowMaeBps(filtered, 60)

  let errorTrend: CalibrationEvaluationResult['errorTrend'] = 'insufficient_data'
  if (sampleCount >= minSamplesRequired && mae20dBps !== null && mae60dBps !== null) {
    if (mae20dBps <= mae60dBps - 10) errorTrend = 'improving'
    else if (mae20dBps >= mae60dBps + 10) errorTrend = 'worsening'
    else errorTrend = 'stable'
  }

  const eligibleForCalibration = sampleCount >= minSamplesRequired
  const recommendedShiftBps = eligibleForCalibration
    ? Math.max(-maxBiasShiftBps, Math.min(maxBiasShiftBps, -signedBiasBps))
    : 0

  const biasPctStr = `${signedBiasBps >= 0 ? '+' : ''}${(signedBiasBps / 100).toFixed(2)}%`
  const maePctStr = `${(maeBps / 100).toFixed(2)}%`
  const diagnosticSummaryZh = eligibleForCalibration
    ? `基于 ${sampleCount} 个已确认交易日对照样本：平均绝对误差 ${maePctStr}，系统偏差 ${biasPctStr}，可启用 ±${(Math.abs(recommendedShiftBps) / 100).toFixed(2)}% 参考偏差校准。`
    : `已累计 ${sampleCount}/${minSamplesRequired} 个确认样本（当前平均绝对误差 ${maePctStr}，系统偏差 ${biasPctStr}），样本达标后自动解锁校准。`
  const diagnosticSummaryEn = eligibleForCalibration
    ? `Based on ${sampleCount} confirmed trading-day samples: MAE ${maePctStr}, signed bias ${biasPctStr}; eligible for ${(recommendedShiftBps / 100).toFixed(2)}% reference bias shift.`
    : `Collected ${sampleCount}/${minSamplesRequired} confirmed samples (MAE ${maePctStr}, signed bias ${biasPctStr}); calibration unlocks once minimum samples are confirmed.`

  return {
    fundCode: code,
    shareClass: sc,
    sampleCount,
    minSamplesRequired,
    eligibleForCalibration,
    signedBiasBps,
    maeBps,
    maxAbsErrorBps: maxAbs,
    within50BpsHitRatePct,
    mae20dBps,
    mae60dBps,
    errorTrend,
    recommendedShiftBps,
    diagnosticSummaryZh,
    diagnosticSummaryEn,
    dataQuality: eligibleForCalibration ? 'CONFIRMED' : 'PARTIAL'
  }
}

export function isValidPositiveFxMicros(fxMicros: number | null | undefined): fxMicros is number {
  return typeof fxMicros === 'number' && Number.isSafeInteger(fxMicros) && fxMicros > 0 && BigInt(fxMicros) <= FX_SCALE_BIGINT * 100_000n
}
