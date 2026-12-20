// Pure deterministic Portfolio Risk & Exposure 6-Flag Dashboard
// and Watchlist 3-Segment Next-Action Mapper (v0.7).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { tShared } from '../i18n/core'
import { getAppLocale } from '../i18n/locale'
import type { AppLocale } from '../i18n/types'
import type {
  AssetClass,
  CurrencyCode,
  DecisionSignalAction,
  DecisionSignalRecord,
  ExposureBucketItem,
  Market,
  PortfolioRiskExposureResult,
  PortfolioRiskFlag,
  RiskFlagStatus,
  ViewScope,
  WatchlistActionSeverity,
  WatchlistItemRecord,
  WatchlistNextActionItem
} from '../types/domain'
import { allocateBigIntLargestRemainder } from './attributionWaterfall'
import { BPS_SCALE_BIGINT, mulDivHalfEven, toSafeNumber } from './money'

// ---------------------------------------------------------------------------
// 1. Portfolio Risk & Exposure 6-Flag Dashboard
// ---------------------------------------------------------------------------

export interface RiskExposureThresholds {
  singleConcentrationWarnBps: number
  singleConcentrationAlertBps: number
  categoryConcentrationWarnBps: number
  categoryConcentrationAlertBps: number
  drawdownWarnBps: number
  drawdownAlertBps: number
  stopLossNearBufferBps: number
}

export const DEFAULT_RISK_EXPOSURE_THRESHOLDS: RiskExposureThresholds = {
  singleConcentrationWarnBps: 2000, // 20%
  singleConcentrationAlertBps: 3000, // 30%
  categoryConcentrationWarnBps: 4500, // 45%
  categoryConcentrationAlertBps: 6000, // 60%
  drawdownWarnBps: 1000, // 10%
  drawdownAlertBps: 2000, // 20%
  stopLossNearBufferBps: 300 // within 3% of stop loss
}

export interface RiskExposurePositionInput {
  assetId: string
  symbol: string
  name: string
  market: Market
  assetClass: AssetClass
  currency: CurrencyCode
  marketValueBaseMinor: number | null
  marketPriceScaled: number | null
  missingPrice: boolean
  missingFx: boolean
  staleQuote?: boolean
  stopLossPriceScaled?: number | null
  targetPriceScaled?: number | null
}

export interface RiskExposureCashInput {
  currency: CurrencyCode
  valueBaseMinor: number
  missingFx?: boolean
  staleFx?: boolean
}

export const CANONICAL_TICKER_RE = /^[A-Z0-9][A-Z0-9._-]{0,19}$/

export function sanitizeTickerForRatioMode(
  rawSymbol: string,
  fallbackPrefix: 'ASSET' | 'ITEM',
  index: number
): string {
  const upper = rawSymbol.trim().toUpperCase()
  if (CANONICAL_TICKER_RE.test(upper)) {
    return upper
  }
  return `${fallbackPrefix}-${index + 1}`
}

/**
 * Sanitizes a PortfolioRiskExposureResult for `privacy_ratio_only` mode by stripping
 * any editable asset display names from flag details/metrics and enforcing canonical tickers.
 */
export function sanitizeRiskExposureForRatioMode(
  result: PortfolioRiskExposureResult,
  locale: AppLocale = getAppLocale()
): PortfolioRiskExposureResult {
  const safeFlags: PortfolioRiskFlag[] = result.flags.map((flag) => {
    const safeAffected = flag.affectedSymbols.map((sym, idx) =>
      sanitizeTickerForRatioMode(sym, 'ASSET', idx)
    )
    const affectedText = safeAffected.length > 0 ? safeAffected.join(', ') : 'none'

    let safeMetricText = flag.metricText
    let safeDetail = flag.detail

    if (flag.id === 'single_concentration') {
      const pctMatch = /(\d+(?:\.\d+)?%)/.exec(flag.metricText)
      const pct = pctMatch ? pctMatch[1] : flag.status === 'unavailable' ? 'N/A' : '0.00%'
      const topCode = safeAffected[0] ?? 'TOP-1'
      safeMetricText = flag.status === 'unavailable' ? tShared(locale, 'backend:valuationIncomplete') : `${topCode} ${pct}`
      safeDetail =
        flag.status === 'unavailable'
          ? tShared(locale, 'backend:riskCoverageMissing')
          : tShared(locale, 'backend:riskLargestRatio', { topCode, pct, status: flag.status })
    } else if (flag.id === 'stop_loss_or_target') {
      safeDetail =
        flag.status === 'alert'
          ? tShared(locale, 'backend:riskStopTriggered', { affectedText })
          : flag.status === 'warning'
            ? tShared(locale, 'backend:riskStopReview', { affectedText })
            : flag.status === 'unavailable'
              ? tShared(locale, 'backend:riskStopUnavailable')
              : tShared(locale, 'backend:riskStopClear')
    } else if (flag.id === 'defensive_ai_signal') {
      safeDetail =
        flag.status === 'alert'
          ? tShared(locale, 'backend:riskSignalSell', { affectedText })
          : flag.status === 'warning'
            ? tShared(locale, 'backend:riskSignalReview', { affectedText })
            : flag.status === 'unavailable'
              ? tShared(locale, 'backend:riskSignalNone')
              : tShared(locale, 'backend:riskSignalClear')
    } else if (flag.id === 'price_fx_quality') {
      safeDetail =
        flag.status === 'alert'
          ? tShared(locale, 'backend:riskQualityMissing', { affectedText })
          : flag.status === 'warning'
            ? tShared(locale, 'backend:riskQualityStale')
            : flag.status === 'unavailable'
              ? tShared(locale, 'backend:riskPortfolioEmpty')
              : tShared(locale, 'backend:riskQualityClear')
    }

    return {
      ...flag,
      metricText: safeMetricText,
      detail: safeDetail,
      affectedSymbols: safeAffected
    }
  })

  return {
    ...result,
    flags: safeFlags
  }
}

export interface ComputePortfolioRiskExposureInput {
  scope: ViewScope
  groupScopeKey: string
  asOfDate: string
  baseCurrency: CurrencyCode
  positions: RiskExposurePositionInput[]
  cashBalances?: RiskExposureCashInput[]
  missingFxCount?: number
  staleFxCount?: number
  /** Current drawdown ratio (e.g. -0.12 or 0.12 for 12% drawdown); null if unavailable */
  currentDrawdownRatio?: number | null
  /** Historical max drawdown ratio; null if unavailable */
  maxDrawdownRatio?: number | null
  activeSignals?: DecisionSignalRecord[]
  thresholds?: Partial<RiskExposureThresholds>
  /** When true, strips editable asset names and non-canonical symbols from flag details/metrics */
  privacyRatioOnly?: boolean
}

export function getMarketLabels(locale: AppLocale): Record<Market, string> {
  return {
    CN_A: tShared(locale, 'backend:marketMainland'),
    CN_ETF: tShared(locale, 'backend:marketEtf'),
    CN_OTC_FUND: tShared(locale, 'backend:marketFunds'),
    HK: tShared(locale, 'backend:marketHk'),
    US: tShared(locale, 'backend:marketUs'),
    JP: tShared(locale, 'backend:marketJp'),
    KR: tShared(locale, 'backend:marketKr'),
    CASH_FI: tShared(locale, 'backend:marketCash'),
    GOLD_CN: tShared(locale, 'backend:marketDomesticGold'),
    GOLD_INTL: tShared(locale, 'backend:marketGlobalGold'),
    CRYPTO: tShared(locale, 'backend:marketCrypto'),
    NON_STANDARD: tShared(locale, 'backend:marketOther')
  }
}

export function getAssetClassLabels(locale: AppLocale): Record<AssetClass, string> {
  return {
    equity_cn: tShared(locale, 'backend:classMainland'),
    equity_hk: tShared(locale, 'backend:classHk'),
    equity_us: tShared(locale, 'backend:classUs'),
    equity_global: tShared(locale, 'backend:classGlobal'),
    etf: tShared(locale, 'backend:classEtf'),
    mutual_fund: tShared(locale, 'backend:classMutualFund'),
    cash: tShared(locale, 'backend:classCash'),
    fixed_income: tShared(locale, 'backend:classFixedIncome'),
    gold: tShared(locale, 'backend:classGold'),
    crypto: tShared(locale, 'backend:marketCrypto'),
    bank_wealth: tShared(locale, 'backend:classBank'),
    real_estate: tShared(locale, 'backend:classRealEstate'),
    liability: tShared(locale, 'backend:classDebt'),
    other: tShared(locale, 'backend:classOther')
  }
}

function formatBpsPct(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`
}

function aggregateExposureBuckets(
  entries: Array<{ key: string; label: string; valueBig: bigint; count: number }>
): ExposureBucketItem[] {
  const map = new Map<string, { label: string; valueBig: bigint; count: number }>()
  for (const e of entries) {
    if (e.valueBig <= 0n) continue
    const prev = map.get(e.key)
    if (prev) {
      prev.valueBig += e.valueBig
      prev.count += e.count
    } else {
      map.set(e.key, { label: e.label, valueBig: e.valueBig, count: e.count })
    }
  }

  const nonZero = Array.from(map.entries())
    .map(([key, v]) => ({ key, label: v.label, valueBig: v.valueBig, count: v.count }))
    .sort((a, b) => {
      if (b.valueBig !== a.valueBig) return b.valueBig > a.valueBig ? 1 : -1
      return a.key.localeCompare(b.key)
    })

  if (nonZero.length === 0) return []

  const weights = allocateBigIntLargestRemainder(
    BPS_SCALE_BIGINT,
    nonZero.map((item) => ({ key: item.key, weight: item.valueBig }))
  )

  return nonZero.map((item) => ({
    key: item.key,
    label: item.label,
    valueBaseMinor: toSafeNumber(item.valueBig, `exposure.${item.key}`),
    weightBps: toSafeNumber(weights[item.key] ?? 0n, `exposure.weight.${item.key}`),
    holdingCount: item.count
  }))
}

/**
 * Computes the 6-flag Portfolio Risk & Exposure Dashboard and full non-zero market/currency/assetClass
 * exposure breakdowns (never silently dropping tail groups).
 *
 * Strict invariant:
 * NEVER claims `normal` when price coverage is incomplete or FX is stale/missing.
 */
export function computePortfolioRiskExposure(
  input: ComputePortfolioRiskExposureInput,
  locale: AppLocale = getAppLocale()
): PortfolioRiskExposureResult {
  const assetClassLabels = getAssetClassLabels(locale)
  const marketLabels = getMarketLabels(locale)
  const t: RiskExposureThresholds = {
    ...DEFAULT_RISK_EXPOSURE_THRESHOLDS,
    ...(input.thresholds ?? {})
  }

  const nonLiabilityPositions = input.positions.filter((p) => p.assetClass !== 'liability')
  const missingPricePositions = nonLiabilityPositions.filter(
    (p) => p.missingPrice || p.marketValueBaseMinor == null
  )
  const staleQuotePositions = nonLiabilityPositions.filter((p) => p.staleQuote === true)
  const missingFxFromPositions = nonLiabilityPositions.filter((p) => p.missingFx).length
  const missingFxFromCash = (input.cashBalances ?? []).filter((c) => c.missingFx === true).length
  const staleFxFromCash = (input.cashBalances ?? []).filter((c) => c.staleFx === true).length

  const missingPriceCount = missingPricePositions.length
  const staleQuoteCount = staleQuotePositions.length
  const missingFxCount = Math.max(
    Math.trunc(input.missingFxCount ?? 0),
    missingFxFromPositions + missingFxFromCash
  )
  const staleFxCount = Math.max(Math.trunc(input.staleFxCount ?? 0), staleFxFromCash)

  const valuationComplete = missingPriceCount === 0 && missingFxCount === 0
  const fxQualityComplete = missingFxCount === 0 && staleFxCount === 0
  const hasAnyStaleQuality = staleQuoteCount > 0 || staleFxCount > 0

  // Aggregate FULL non-zero market, currency, and assetClass exposure
  const marketRaw: Array<{ key: string; label: string; valueBig: bigint; count: number }> = []
  const currencyRaw: Array<{ key: string; label: string; valueBig: bigint; count: number }> = []
  const classRaw: Array<{ key: string; label: string; valueBig: bigint; count: number }> = []

  // Group valued holdings by stable instrument identity (`market:SYMBOL`) for single-holding concentration
  // NEVER merge duplicate symbols across different markets (e.g. CN_A 000001 vs CN_OTC_FUND 000001)
  const byInstrument = new Map<
    string,
    { symbol: string; market: Market; label: string; valueBig: bigint }
  >()
  let totalValuedBig = 0n

  for (const p of nonLiabilityPositions) {
    if (p.marketValueBaseMinor == null || p.marketValueBaseMinor <= 0) continue
    const valBig = BigInt(Math.trunc(p.marketValueBaseMinor))
    totalValuedBig += valBig

    const normSym = p.symbol.trim().toUpperCase()
    const instKey = `${p.market}:${normSym}`
    const prevInst = byInstrument.get(instKey)
    if (prevInst) {
      prevInst.valueBig += valBig
    } else {
      byInstrument.set(instKey, {
        symbol: normSym,
        market: p.market,
        label: input.privacyRatioOnly ? normSym : `${p.name} (${p.symbol})`,
        valueBig: valBig
      })
    }

    marketRaw.push({
      key: p.market,
      label: marketLabels[p.market] ?? p.market,
      valueBig: valBig,
      count: 1
    })
    currencyRaw.push({
      key: p.currency,
      label: p.currency,
      valueBig: valBig,
      count: 1
    })
    classRaw.push({
      key: p.assetClass,
      label: assetClassLabels[p.assetClass] ?? p.assetClass,
      valueBig: valBig,
      count: 1
    })
  }

  for (const c of input.cashBalances ?? []) {
    if (c.valueBaseMinor <= 0) continue
    const valBig = BigInt(Math.trunc(c.valueBaseMinor))
    totalValuedBig += valBig
    marketRaw.push({
      key: 'CASH_FI',
      label: marketLabels.CASH_FI,
      valueBig: valBig,
      count: 1
    })
    currencyRaw.push({
      key: c.currency,
      label: c.currency,
      valueBig: valBig,
      count: 1
    })
    classRaw.push({
      key: 'cash',
      label: assetClassLabels.cash,
      valueBig: valBig,
      count: 1
    })
  }

  const marketExposure = aggregateExposureBuckets(marketRaw)
  const currencyExposure = aggregateExposureBuckets(currencyRaw)
  const assetClassExposure = aggregateExposureBuckets(classRaw)

  // --- Flag 1: single_concentration ---
  let singleFlag: PortfolioRiskFlag
  if (totalValuedBig <= 0n || !valuationComplete) {
    singleFlag = {
      id: 'single_concentration',
      title: tShared(locale, 'backend:riskSingle'),
      status: 'unavailable',
      metricText: totalValuedBig <= 0n ? tShared(locale, 'backend:riskNoValue') : tShared(locale, 'backend:valuationIncomplete'),
      thresholdText: tShared(locale, 'backend:riskThreshold', { warn: formatBpsPct(t.singleConcentrationWarnBps), alert: formatBpsPct(t.singleConcentrationAlertBps) }),
      detail:
        totalValuedBig <= 0n
          ? tShared(locale, 'backend:riskNoValueSingle')
          : tShared(locale, 'backend:riskSingleMissing', { missingPriceCount, missingFxCount }),
      affectedSymbols: missingPricePositions.map((p) => p.symbol)
    }
  } else {
    const sortedSymbols = Array.from(byInstrument.values())
      .map((info) => ({
        symbol: info.symbol,
        label: info.label,
        weightBps: toSafeNumber(
          mulDivHalfEven(info.valueBig, BPS_SCALE_BIGINT, totalValuedBig),
          'risk.singleWeightBps'
        )
      }))
      .sort((a, b) => b.weightBps - a.weightBps)

    const top = sortedSymbols[0]
    const topBps = top?.weightBps ?? 0
    let status: RiskFlagStatus = 'normal'
    let detail = top
      ? tShared(locale, 'backend:riskSingleOk', { label: top.label, weight: formatBpsPct(topBps) })
      : tShared(locale, 'backend:riskCashOnly')
    if (topBps >= t.singleConcentrationAlertBps) {
      status = 'alert'
      detail = tShared(locale, 'backend:riskAboveAlertSingle', { label: top.label, weight: formatBpsPct(topBps), alert: formatBpsPct(t.singleConcentrationAlertBps) })
    } else if (topBps >= t.singleConcentrationWarnBps) {
      status = 'warning'
      detail = tShared(locale, 'backend:riskAboveWarningSingle', { label: top.label, weight: formatBpsPct(topBps), warn: formatBpsPct(t.singleConcentrationWarnBps) })
    } else if (hasAnyStaleQuality) {
      status = 'warning'
      detail = tShared(locale, 'backend:riskSingleStale', { weight: formatBpsPct(topBps) })
    }
    singleFlag = {
      id: 'single_concentration',
      title: tShared(locale, 'backend:riskSingle'),
      status,
      metricText: top ? `${top.symbol} ${formatBpsPct(topBps)}` : '0.00%',
      thresholdText: tShared(locale, 'backend:riskThreshold', { warn: formatBpsPct(t.singleConcentrationWarnBps), alert: formatBpsPct(t.singleConcentrationAlertBps) }),
      detail,
      affectedSymbols: sortedSymbols
        .filter((s) => s.weightBps >= t.singleConcentrationWarnBps)
        .map((s) => s.symbol)
    }
  }

  // --- Flag 2: category_concentration ---
  let categoryFlag: PortfolioRiskFlag
  if (totalValuedBig <= 0n || !valuationComplete) {
    categoryFlag = {
      id: 'category_concentration',
      title: tShared(locale, 'backend:riskClass'),
      status: 'unavailable',
      metricText: totalValuedBig <= 0n ? tShared(locale, 'backend:riskNoValue') : tShared(locale, 'backend:valuationIncomplete'),
      thresholdText: tShared(locale, 'backend:riskThreshold', { warn: formatBpsPct(t.categoryConcentrationWarnBps), alert: formatBpsPct(t.categoryConcentrationAlertBps) }),
      detail:
        totalValuedBig <= 0n
          ? tShared(locale, 'backend:riskNoValueClass')
          : tShared(locale, 'backend:riskClassMissing'),
      affectedSymbols: []
    }
  } else {
    const topClass = assetClassExposure[0]
    const topBps = topClass?.weightBps ?? 0
    let status: RiskFlagStatus = 'normal'
    let detail = topClass
      ? tShared(locale, 'backend:riskClassOk', { label: topClass.label, weight: formatBpsPct(topBps) })
      : tShared(locale, 'backend:riskClassEmpty')
    if (topBps >= t.categoryConcentrationAlertBps) {
      status = 'alert'
      detail = tShared(locale, 'backend:riskAboveAlertClass', { label: topClass.label, weight: formatBpsPct(topBps), alert: formatBpsPct(t.categoryConcentrationAlertBps) })
    } else if (topBps >= t.categoryConcentrationWarnBps) {
      status = 'warning'
      detail = tShared(locale, 'backend:riskAboveWarningClass', { label: topClass.label, weight: formatBpsPct(topBps), warn: formatBpsPct(t.categoryConcentrationWarnBps) })
    } else if (hasAnyStaleQuality) {
      status = 'warning'
      detail = tShared(locale, 'backend:riskClassStale', { label: topClass?.label ?? '-', weight: formatBpsPct(topBps) })
    }
    categoryFlag = {
      id: 'category_concentration',
      title: tShared(locale, 'backend:riskClass'),
      status,
      metricText: topClass ? `${topClass.label} ${formatBpsPct(topBps)}` : '0.00%',
      thresholdText: tShared(locale, 'backend:riskThreshold', { warn: formatBpsPct(t.categoryConcentrationWarnBps), alert: formatBpsPct(t.categoryConcentrationAlertBps) }),
      detail,
      affectedSymbols: []
    }
  }

  // --- Flag 3: drawdown ---
  let drawdownFlag: PortfolioRiskFlag
  const ddSource =
    input.currentDrawdownRatio != null
      ? input.currentDrawdownRatio
      : input.maxDrawdownRatio != null
        ? input.maxDrawdownRatio
        : null

  if (ddSource == null || !Number.isFinite(ddSource) || !valuationComplete) {
    drawdownFlag = {
      id: 'drawdown',
      title: tShared(locale, 'backend:riskDrawdown'),
      status: 'unavailable',
      metricText: ddSource == null ? tShared(locale, 'backend:riskDrawdownEmpty') : tShared(locale, 'backend:valuationIncomplete'),
      thresholdText: tShared(locale, 'backend:riskDrawdownThreshold', { warn: formatBpsPct(t.drawdownWarnBps), alert: formatBpsPct(t.drawdownAlertBps) }),
      detail:
        ddSource == null
          ? tShared(locale, 'backend:riskDrawdownShort')
          : tShared(locale, 'backend:riskDrawdownMissing'),
      affectedSymbols: []
    }
  } else {
    const ddBps = Math.round(Math.abs(ddSource) * 10_000)
    const drawdown = (ddBps > 0 ? '-' : '') + formatBpsPct(ddBps)
    let status: RiskFlagStatus = 'normal'
    let detail = tShared(locale, 'backend:riskDrawdownOk', { drawdown })
    if (ddBps >= t.drawdownAlertBps) {
      status = 'alert'
      detail = tShared(locale, 'backend:riskDrawdownAlert', { drawdown, alert: formatBpsPct(t.drawdownAlertBps) })
    } else if (ddBps >= t.drawdownWarnBps) {
      status = 'warning'
      detail = tShared(locale, 'backend:riskDrawdownWarning', { drawdown, warn: formatBpsPct(t.drawdownWarnBps) })
    } else if (hasAnyStaleQuality) {
      status = 'warning'
      detail = tShared(locale, 'backend:riskDrawdownStale', { drawdown })
    }
    drawdownFlag = {
      id: 'drawdown',
      title: tShared(locale, 'backend:riskDrawdown'),
      status,
      metricText: drawdown,
      thresholdText: tShared(locale, 'backend:riskDrawdownThreshold', { warn: formatBpsPct(t.drawdownWarnBps), alert: formatBpsPct(t.drawdownAlertBps) }),
      detail,
      affectedSymbols: []
    }
  }

  // --- Flag 4: stop_loss_or_target ---
  const configuredGuardPositions = nonLiabilityPositions.filter(
    (p) =>
      (p.stopLossPriceScaled != null && p.stopLossPriceScaled > 0) ||
      (p.targetPriceScaled != null && p.targetPriceScaled > 0)
  )
  let stopTargetFlag: PortfolioRiskFlag
  if (configuredGuardPositions.length === 0) {
    stopTargetFlag = {
      id: 'stop_loss_or_target',
      title: tShared(locale, 'backend:riskStopTarget'),
      status: 'unavailable',
      metricText: tShared(locale, 'backend:riskUnconfigured'),
      thresholdText: tShared(locale, 'backend:riskStopBasis'),
      detail: tShared(locale, 'backend:riskNoStops'),
      affectedSymbols: []
    }
  } else {
    const stopBreached: string[] = []
    const nearStopOrTargetHit: string[] = []
    const unpricedConfigured: string[] = []

    for (const p of configuredGuardPositions) {
      if (p.missingPrice || p.marketPriceScaled == null || p.marketPriceScaled <= 0) {
        unpricedConfigured.push(p.symbol)
        continue
      }
      const priceBig = BigInt(Math.trunc(p.marketPriceScaled))
      if (p.stopLossPriceScaled != null && p.stopLossPriceScaled > 0) {
        const stopBig = BigInt(Math.trunc(p.stopLossPriceScaled))
        if (priceBig <= stopBig) {
          stopBreached.push(p.symbol)
          continue
        }
        const bufferBps = toSafeNumber(
          mulDivHalfEven(priceBig - stopBig, BPS_SCALE_BIGINT, stopBig),
          'risk.stopBufferBps'
        )
        if (bufferBps <= t.stopLossNearBufferBps) {
          nearStopOrTargetHit.push(p.symbol)
        }
      }
      if (p.targetPriceScaled != null && p.targetPriceScaled > 0) {
        const targetBig = BigInt(Math.trunc(p.targetPriceScaled))
        if (priceBig >= targetBig && !nearStopOrTargetHit.includes(p.symbol)) {
          nearStopOrTargetHit.push(p.symbol)
        }
      }
    }

    if (stopBreached.length > 0) {
      stopTargetFlag = {
        id: 'stop_loss_or_target',
        title: tShared(locale, 'backend:riskStopTarget'),
        status: 'alert',
        metricText: tShared(locale, 'backend:riskStopCount', { total: stopBreached.length }),
        thresholdText: tShared(locale, 'backend:riskStopThreshold'),
        detail: tShared(locale, 'backend:riskStopped', { symbols: stopBreached.join(locale === 'en' ? ', ' : '、') }),
        affectedSymbols: stopBreached
      }
    } else if (unpricedConfigured.length > 0 || !valuationComplete) {
      stopTargetFlag = {
        id: 'stop_loss_or_target',
        title: tShared(locale, 'backend:riskStopTarget'),
        status: 'unavailable',
        metricText: tShared(locale, 'backend:riskQuotesMissing'),
        thresholdText: tShared(locale, 'backend:riskStopNeedsQuotes'),
        detail: tShared(locale, 'backend:riskStopIncomplete'),
        affectedSymbols: unpricedConfigured
      }
    } else if (nearStopOrTargetHit.length > 0) {
      stopTargetFlag = {
        id: 'stop_loss_or_target',
        title: tShared(locale, 'backend:riskStopTarget'),
        status: 'warning',
        metricText: tShared(locale, 'backend:riskStopNear', { total: nearStopOrTargetHit.length }),
        thresholdText: tShared(locale, 'backend:riskStopNearBoundary', { buffer: formatBpsPct(t.stopLossNearBufferBps) }),
        detail: tShared(locale, 'backend:riskWatchStops', { symbols: nearStopOrTargetHit.join(locale === 'en' ? ', ' : '、') }),
        affectedSymbols: nearStopOrTargetHit
      }
    } else if (hasAnyStaleQuality) {
      stopTargetFlag = {
        id: 'stop_loss_or_target',
        title: tShared(locale, 'backend:riskStopTarget'),
        status: 'warning',
        metricText: tShared(locale, 'backend:riskStaleQuote'),
        thresholdText: tShared(locale, 'backend:riskRefreshQuotes'),
        detail: tShared(locale, 'backend:riskStopStale'),
        affectedSymbols: []
      }
    } else {
      stopTargetFlag = {
        id: 'stop_loss_or_target',
        title: tShared(locale, 'backend:riskStopTarget'),
        status: 'normal',
        metricText: tShared(locale, 'backend:riskNormal', { total: configuredGuardPositions.length }),
        thresholdText: tShared(locale, 'backend:riskAllSafe'),
        detail: tShared(locale, 'backend:riskAllStopsSafe'),
        affectedSymbols: []
      }
    }
  }

  // --- Flag 5: defensive_ai_signal (strict instrument-identity join: assetId OR (market, symbol)) ---
  const heldAssetIds = new Set(nonLiabilityPositions.map((p) => p.assetId))
  const heldMarketSymbols = new Set(
    nonLiabilityPositions.map((p) => `${p.market}:${p.symbol.trim().toUpperCase()}`)
  )
  const activeSignals = (input.activeSignals ?? []).filter((s) => s.status === 'active')
  const relevantSignals = activeSignals.filter((s) => {
    if (s.assetId && heldAssetIds.has(s.assetId)) {
      return true
    }
    if (s.market) {
      return heldMarketSymbols.has(`${s.market}:${s.symbol.trim().toUpperCase()}`)
    }
    // Skip ambiguous market-null & assetId-null signals to prevent cross-market collisions
    return false
  })

  let aiFlag: PortfolioRiskFlag
  if (relevantSignals.length === 0) {
    aiFlag = {
      id: 'defensive_ai_signal',
      title: tShared(locale, 'backend:riskDefensive'),
      status: 'unavailable',
      metricText: tShared(locale, 'backend:riskNoReports'),
      thresholdText: tShared(locale, 'backend:riskSignalsSource'),
      detail: tShared(locale, 'backend:riskSignalsEmpty'),
      affectedSymbols: []
    }
  } else {
    const sellSymbols = Array.from(
      new Set(relevantSignals.filter((s) => s.finalAction === 'sell').map((s) => s.symbol))
    )
    const reduceSymbols = Array.from(
      new Set(relevantSignals.filter((s) => s.finalAction === 'reduce').map((s) => s.symbol))
    )
    if (sellSymbols.length > 0) {
      aiFlag = {
        id: 'defensive_ai_signal',
        title: tShared(locale, 'backend:riskDefensive'),
        status: 'alert',
        metricText: tShared(locale, 'backend:riskSellNumber', { total: sellSymbols.length }),
        thresholdText: tShared(locale, 'backend:riskSignalKinds'),
        detail: tShared(locale, 'backend:riskSell', { symbols: sellSymbols.join(locale === 'en' ? ', ' : '、') }),
        affectedSymbols: sellSymbols
      }
    } else if (reduceSymbols.length > 0) {
      aiFlag = {
        id: 'defensive_ai_signal',
        title: tShared(locale, 'backend:riskDefensive'),
        status: 'warning',
        metricText: tShared(locale, 'backend:riskReduceNumber', { total: reduceSymbols.length }),
        thresholdText: tShared(locale, 'backend:riskSignalKinds'),
        detail: tShared(locale, 'backend:riskTrim', { symbols: reduceSymbols.join(locale === 'en' ? ', ' : '、') }),
        affectedSymbols: reduceSymbols
      }
    } else if (!valuationComplete || hasAnyStaleQuality) {
      aiFlag = {
        id: 'defensive_ai_signal',
        title: tShared(locale, 'backend:riskDefensive'),
        status: 'warning',
        metricText: tShared(locale, 'backend:riskRefreshData'),
        thresholdText: tShared(locale, 'backend:riskResearchRefresh'),
        detail: tShared(locale, 'backend:riskSignalStale'),
        affectedSymbols: []
      }
    } else {
      aiFlag = {
        id: 'defensive_ai_signal',
        title: tShared(locale, 'backend:riskDefensive'),
        status: 'normal',
        metricText: tShared(locale, 'backend:riskSignalClearNumber', { total: relevantSignals.length }),
        thresholdText: tShared(locale, 'backend:riskSignalWatch'),
        detail: tShared(locale, 'backend:riskSignalNoneActive'),
        affectedSymbols: []
      }
    }
  }

  // --- Flag 6: price_fx_quality ---
  let qualityFlag: PortfolioRiskFlag
  if (nonLiabilityPositions.length === 0 && (input.cashBalances ?? []).length === 0) {
    qualityFlag = {
      id: 'price_fx_quality',
      title: tShared(locale, 'backend:riskData'),
      status: 'unavailable',
      metricText: tShared(locale, 'backend:riskNoAssets'),
      thresholdText: tShared(locale, 'backend:riskCoverage'),
      detail: tShared(locale, 'backend:riskEmptyQuality'),
      affectedSymbols: []
    }
  } else if (missingPriceCount > 0 || missingFxCount > 0) {
    qualityFlag = {
      id: 'price_fx_quality',
      title: tShared(locale, 'backend:riskData'),
      status: 'alert',
      metricText: tShared(locale, 'backend:riskMissingQuotes', { missingPriceCount, missingFxCount }),
      thresholdText: tShared(locale, 'backend:riskRequireComplete'),
      detail: tShared(locale, 'backend:riskMissingData', { missingPriceCount, missingFxCount }),
      affectedSymbols: missingPricePositions.map((p) => p.symbol)
    }
  } else if (staleQuoteCount > 0 || staleFxCount > 0) {
    qualityFlag = {
      id: 'price_fx_quality',
      title: tShared(locale, 'backend:riskData'),
      status: 'warning',
      metricText: tShared(locale, 'backend:riskOldQuotes', { staleQuoteCount, staleFxCount }),
      thresholdText: tShared(locale, 'backend:riskRequireCurrent'),
      detail: tShared(locale, 'backend:riskOldData', { staleQuoteCount, staleFxCount }),
      affectedSymbols: staleQuotePositions.map((p) => p.symbol)
    }
  } else {
    qualityFlag = {
      id: 'price_fx_quality',
      title: tShared(locale, 'backend:riskData'),
      status: 'normal',
      metricText: tShared(locale, 'backend:riskFullCoverage'),
      thresholdText: tShared(locale, 'backend:riskCoverage'),
      detail: tShared(locale, 'backend:riskDataComplete'),
      affectedSymbols: []
    }
  }

  const flags: PortfolioRiskFlag[] = [
    singleFlag,
    categoryFlag,
    drawdownFlag,
    stopTargetFlag,
    aiFlag,
    qualityFlag
  ]

  let overallStatus: RiskFlagStatus = 'normal'
  if (flags.some((f) => f.status === 'alert')) {
    overallStatus = 'alert'
  } else if (flags.some((f) => f.status === 'warning')) {
    overallStatus = 'warning'
  } else if (flags.some((f) => f.status === 'unavailable')) {
    overallStatus = 'unavailable'
  }

  const result: PortfolioRiskExposureResult = {
    scope: input.scope,
    groupScopeKey: input.groupScopeKey,
    asOfDate: input.asOfDate,
    baseCurrency: input.baseCurrency,
    overallStatus,
    valuationComplete,
    fxQualityComplete,
    totalValuedAssetsBaseMinor: toSafeNumber(totalValuedBig, 'riskExposure.totalValuedAssets'),
    flags,
    marketExposure,
    currencyExposure,
    assetClassExposure
  }

  return input.privacyRatioOnly ? sanitizeRiskExposureForRatioMode(result, locale) : result
}

// ---------------------------------------------------------------------------
// 2. Watchlist 3-Segment Next-Action Mapper
// ---------------------------------------------------------------------------

export interface ComputeWatchlistNextActionsInput {
  watchlist: WatchlistItemRecord[]
  activeSignals?: DecisionSignalRecord[]
  /** Preferred instrument-keyed map: `${market}:${SYMBOL}` -> reportId */
  latestReportIdByInstrumentKey?: Record<string, string>
  /** Legacy symbol map; only matched for `${market}:${SYMBOL}` keys or unambiguous symbols */
  latestReportIdBySymbol?: Record<string, string>
}

// Rebuild the interpolated text on a language switch without parsing a cached label.
export function getWatchlistChangeLabel(
  metrics: Pick<WatchlistNextActionItem, 'distanceToTargetBps' | 'drawdownFromHighBps' | 'severity'>,
  locale: AppLocale = getAppLocale()
): string {
  const { distanceToTargetBps, drawdownFromHighBps, severity } = metrics
  if (severity === 'unavailable') return tShared(locale, 'backend:watchQuoteUnavailable')
  if (distanceToTargetBps !== null) {
    return tShared(locale, distanceToTargetBps <= 0 ? 'backend:watchBelowTarget' : 'backend:watchAboveTarget', {
      distance: formatBpsPct(Math.abs(distanceToTargetBps))
    })
  }
  if (drawdownFromHighBps !== null) {
    return tShared(locale, 'backend:watchDrawdown', { drawdown: formatBpsPct(drawdownFromHighBps) })
  }
  return tShared(locale, 'backend:watchNoTarget')
}

/**
 * Maps each watchlist item into a crisp 3-segment action card:
 * (`changeLabel`, `statusLabel`, `nextActionLabel`) enriched with latest research report & active signal.
 * Joins signals and reports strictly by `(market, symbol)` (or `assetId`), never cross-joining duplicate
 * symbols across different markets (e.g. CN_A `000001` vs CN_OTC_FUND `000001`).
 */
export function computeWatchlistNextActions(
  input: ComputeWatchlistNextActionsInput,
  locale: AppLocale = getAppLocale()
): WatchlistNextActionItem[] {
  const signalByInstrumentKey = new Map<string, DecisionSignalRecord>()
  for (const sig of input.activeSignals ?? []) {
    if (sig.status !== 'active') continue
    if (!sig.market) continue // Skip ambiguous market-null signals
    const instKey = `${sig.market}:${sig.symbol.trim().toUpperCase()}`
    const existing = signalByInstrumentKey.get(instKey)
    if (!existing || sig.createdAt > existing.createdAt) {
      signalByInstrumentKey.set(instKey, sig)
    }
  }

  // Count symbol occurrences across watchlist to detect ambiguous cross-market symbols
  const symbolMarketCount = new Map<string, number>()
  for (const w of input.watchlist) {
    const symKey = w.symbol.trim().toUpperCase()
    symbolMarketCount.set(symKey, (symbolMarketCount.get(symKey) ?? 0) + 1)
  }

  const normalizedInstrumentReportMap = new Map<string, string>()
  for (const [k, reportId] of Object.entries(input.latestReportIdByInstrumentKey ?? {})) {
    const parts = k.split(':')
    if (parts.length === 2) {
      normalizedInstrumentReportMap.set(`${parts[0].trim()}:${parts[1].trim().toUpperCase()}`, reportId)
    }
  }

  const normalizedLegacyReportMap = new Map<string, string>()
  for (const [sym, reportId] of Object.entries(input.latestReportIdBySymbol ?? {})) {
    const trimmed = sym.trim()
    if (trimmed.includes(':')) {
      const [mkt, code] = trimmed.split(':')
      normalizedInstrumentReportMap.set(`${mkt.trim()}:${code.trim().toUpperCase()}`, reportId)
    } else {
      normalizedLegacyReportMap.set(trimmed.toUpperCase(), reportId)
    }
  }

  return input.watchlist.map((item) => {
    const symKey = item.symbol.trim().toUpperCase()
    const instKey = `${item.market}:${symKey}`
    const activeSignal = signalByInstrumentKey.get(instKey) ?? null
    const isUnambiguousSymbol = (symbolMarketCount.get(symKey) ?? 0) === 1
    const latestReportId =
      activeSignal?.reportId ??
      normalizedInstrumentReportMap.get(instKey) ??
      (isUnambiguousSymbol ? normalizedLegacyReportMap.get(symKey) ?? null : null)
    const activeSignalAction: DecisionSignalAction | null = activeSignal?.finalAction ?? null
    const activeSignalScore: number | null = activeSignal?.adjustedScore ?? null

    let distanceToTargetBps: number | null = null
    if (
      item.latestPriceScaled != null &&
      item.latestPriceScaled > 0 &&
      item.targetBuyPriceScaled != null &&
      item.targetBuyPriceScaled > 0
    ) {
      const latestBig = BigInt(Math.trunc(item.latestPriceScaled))
      const targetBig = BigInt(Math.trunc(item.targetBuyPriceScaled))
      distanceToTargetBps = toSafeNumber(
        mulDivHalfEven(latestBig - targetBig, BPS_SCALE_BIGINT, targetBig),
        'watchlist.distanceToTargetBps'
      )
    }

    let drawdownFromHighBps: number | null = null
    if (
      item.latestPriceScaled != null &&
      item.latestPriceScaled > 0 &&
      item.high52wPriceScaled != null &&
      item.high52wPriceScaled > 0
    ) {
      const latestBig = BigInt(Math.trunc(item.latestPriceScaled))
      const highBig = BigInt(Math.trunc(item.high52wPriceScaled))
      const dd = mulDivHalfEven(highBig - latestBig, BPS_SCALE_BIGINT, highBig)
      drawdownFromHighBps = Math.max(0, toSafeNumber(dd, 'watchlist.drawdownFromHighBps'))
    }

    let statusLabel = tShared(locale, 'backend:watchNeedsQuote')
    let nextActionLabel = tShared(locale, 'backend:watchRefresh')
    let severity: WatchlistActionSeverity = 'unavailable'

    const hasQuote = item.latestPriceScaled != null && item.latestPriceScaled > 0

    if (!hasQuote) {
      statusLabel = tShared(locale, 'backend:riskQuotesMissing')
      nextActionLabel = tShared(locale, 'backend:watchReassess')
      severity = 'unavailable'
    } else {
      const isDefensiveSignal = activeSignalAction === 'sell' || activeSignalAction === 'reduce'
      const isBullishSignal = activeSignalAction === 'strong_buy' || activeSignalAction === 'buy'

      if (item.triggerStatus === 'target_hit' || (distanceToTargetBps !== null && distanceToTargetBps <= 0)) {
        if (isDefensiveSignal) {
          statusLabel = tShared(locale, 'backend:watchTargetCaution')
          nextActionLabel = tShared(locale, 'backend:watchReviewRisks')
          severity = 'caution'
        } else {
          statusLabel = tShared(locale, 'backend:watchTargetMet')
          nextActionLabel = isBullishSignal
            ? tShared(locale, 'backend:watchConfirm')
            : tShared(locale, 'backend:watchReviewCash')
          severity = 'opportunity'
        }
      } else if (
        item.triggerStatus === 'drawdown_hit' ||
        (drawdownFromHighBps !== null &&
          item.drawdownFromHighBps != null &&
          drawdownFromHighBps >= item.drawdownFromHighBps)
      ) {
        if (isDefensiveSignal) {
          statusLabel = tShared(locale, 'backend:watchDrawdownCaution')
          nextActionLabel = tShared(locale, 'backend:watchReviewFundamentals')
          severity = 'caution'
        } else {
          statusLabel = tShared(locale, 'backend:watchDrawdownMet')
          nextActionLabel = tShared(locale, 'backend:watchResearch')
          severity = 'opportunity'
        }
      } else if (isDefensiveSignal) {
        statusLabel = tShared(locale, 'backend:watchResearchCaution')
        nextActionLabel = tShared(locale, 'backend:watchWait')
        severity = 'caution'
      } else if (distanceToTargetBps !== null && distanceToTargetBps <= 500) {
        statusLabel = tShared(locale, 'backend:watchClose')
        nextActionLabel = tShared(locale, 'backend:watchReserve')
        severity = 'opportunity'
      } else {
        statusLabel = item.targetBuyPriceScaled ? tShared(locale, 'backend:watchTracking') : tShared(locale, 'backend:watchMissingTarget')
        nextActionLabel = item.targetBuyPriceScaled
          ? tShared(locale, 'backend:watchWaitTarget')
          : tShared(locale, 'backend:watchSetTarget')
        severity = 'info'
      }
    }

    return {
      watchlistId: item.id,
      symbol: item.symbol,
      name: item.name,
      market: item.market,
      currency: item.currency,
      changeLabel: getWatchlistChangeLabel({ distanceToTargetBps, drawdownFromHighBps, severity }, locale),
      statusLabel,
      nextActionLabel,
      severity,
      latestReportId,
      activeSignalAction,
      activeSignalScore,
      distanceToTargetBps,
      drawdownFromHighBps
    }
  })
}
