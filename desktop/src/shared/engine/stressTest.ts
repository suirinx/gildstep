import { tShared, getAppLocale, type AppLocale } from '../i18n/core'
import type {
  AssetClass,
  AssetCorrelationMatrixResult,
  ComputedPosition,
  CorrelationAssetDescriptor,
  CorrelationCell,
  CorrelationPairAlert,
  CurrencyCode,
  PortfolioSummary,
  PriceObservationRecord,
  StressAssetClassImpact,
  StressHoldingImpact,
  StressScenarioId,
  StressShockConfig,
  StressTestResult
} from '../types/domain'
import { getTodayIsoInTimezone } from './obligations'

function toMarketCalendarDate(isoTimestamp: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoTimestamp)) return isoTimestamp
  const ms = Date.parse(isoTimestamp)
  if (!Number.isFinite(ms)) return isoTimestamp.slice(0, 10)
  return getTodayIsoInTimezone(new Date(ms), 'Asia/Shanghai')
}

export const MIN_CORRELATION_OVERLAP_RETURNS = 5
export const HIGH_CORRELATION_ALERT_THRESHOLD = 0.75

export function getBuiltinStressScenarios(locale: AppLocale = getAppLocale()): readonly StressShockConfig[] {
  return [
    {
      scenarioId: 'cn_hk_selloff',
      name: tShared(locale, 'planning:stressChina'),
      description: tShared(locale, 'planning:stressChinaDetail'),
      assetClassShockBps: {
        equity_cn: -2500,
        equity_hk: -2500,
        etf: -2200,
        mutual_fund: -2000,
        equity_us: -800,
        equity_global: -1000,
        gold: 500,
        fixed_income: 150,
        crypto: -1500
      },
      marketShockBps: {
        CN_A: -2500,
        CN_ETF: -2500,
        CN_OTC_FUND: -2200,
        HK: -2500,
        US: -800,
        JP: -1000,
        KR: -1200
      },
      fxShockBpsByCurrency: {
        USD: 300,
        HKD: 300
      }
    },
    {
      scenarioId: 'us_tech_drawdown',
      name: tShared(locale, 'planning:stressUs'),
      description: tShared(locale, 'planning:stressUsDetail'),
      assetClassShockBps: {
        equity_us: -3000,
        equity_global: -2200,
        crypto: -4000,
        equity_hk: -1500,
        equity_cn: -1000,
        etf: -1500,
        mutual_fund: -1200,
        fixed_income: 300,
        gold: 400
      },
      marketShockBps: {
        US: -3000,
        CRYPTO: -4000,
        HK: -1500,
        CN_A: -1000,
        JP: -1800,
        KR: -2000
      },
      fxShockBpsByCurrency: {
        USD: -200,
        HKD: -200
      }
    },
    {
      scenarioId: 'fx_cny_appreciate',
      name: tShared(locale, 'planning:stressFxUp'),
      description: tShared(locale, 'planning:stressFxUpDetail'),
      assetClassShockBps: {},
      fxShockBpsByCurrency: {
        USD: -800,
        HKD: -800,
        EUR: -800,
        JPY: -800,
        GBP: -800,
        SGD: -800,
        KRW: -800
      }
    },
    {
      scenarioId: 'fx_cny_depreciate',
      name: tShared(locale, 'planning:stressFxDown'),
      description: tShared(locale, 'planning:stressFxDownDetail'),
      assetClassShockBps: {},
      fxShockBpsByCurrency: {
        USD: 800,
        HKD: 800,
        EUR: 800,
        JPY: 800,
        GBP: 800,
        SGD: 800,
        KRW: 800
      }
    },
    {
      scenarioId: 'stock_bond_double_kill',
      name: tShared(locale, 'planning:stressInflation'),
      description: tShared(locale, 'planning:stressInflationDetail'),
      assetClassShockBps: {
        equity_cn: -2000,
        equity_hk: -2000,
        equity_us: -2000,
        equity_global: -2000,
        etf: -1800,
        mutual_fund: -1600,
        fixed_income: -800,
        bank_wealth: -300,
        gold: 1200,
        crypto: -3000
      }
    }
  ]
}

export const BUILTIN_STRESS_SCENARIOS = getBuiltinStressScenarios('zh-CN')

export function getStressScenarioById(id: StressScenarioId, locale: AppLocale = getAppLocale()): StressShockConfig {
  const found = getBuiltinStressScenarios(locale).find((s) => s.scenarioId === id)
  if (found) return found
  return {
    scenarioId: 'custom',
    name: tShared(locale, 'planning:stressCustom'),
    description: tShared(locale, 'planning:stressCustomDetail'),
    assetClassShockBps: {}
  }
}

function clampShockBps(bps: number | undefined): number {
  if (typeof bps !== 'number' || !Number.isFinite(bps)) return 0
  return Math.max(-9900, Math.min(30000, Math.round(bps)))
}

function applyCombinedShockMinor(
  baseMinor: number,
  priceShockBps: number,
  fxShockBps: number
): number {
  // Exact multiplicative combination: (10000 + p) * (10000 + f) / 100_000_000 using BigInt
  const pFactor = BigInt(10_000 + priceShockBps)
  const fFactor = BigInt(10_000 + fxShockBps)
  const combinedNumerator = BigInt(Math.round(baseMinor)) * pFactor * fFactor
  const denom = 100_000_000n
  const half = denom / 2n
  const rounded =
    combinedNumerator >= 0n
      ? (combinedNumerator + half) / denom
      : (combinedNumerator - half) / denom
  return Number(rounded)
}

export interface RunStressTestInput {
  summary: PortfolioSummary
  positions: readonly ComputedPosition[]
  cashByCurrencyBaseMinor: ReadonlyArray<{
    currency: CurrencyCode
    availableBaseMinor: number
    frozenBaseMinor: number
    /** Optional total cash converted identically to baseline `totalMinor` (avoids split-rounding drift at 0% shock) */
    totalBaseMinor?: number
  }>
  mandatoryReservedBaseMinor: number
  scenario: StressShockConfig
}

/**
 * Deterministic multi-factor portfolio stress test:
 * - Applies asset-class (or explicit market override) price shocks + currency FX shocks.
 * - Liabilities do NOT shrink during asset drawdowns.
 * - Non-investment assets (e.g. real estate) remain at 0% shock unless explicitly configured.
 * - Checks whether post-shock available cash still covers mandatory upcoming bill reserves.
 */
export function runPortfolioStressTest(input: RunStressTestInput, locale: AppLocale = getAppLocale()): StressTestResult {
  const { summary, positions, cashByCurrencyBaseMinor, mandatoryReservedBaseMinor, scenario } =
    input
  // Resolve only the built-in copy. A custom scenario keeps the user's labels and shock values.
  const preset = BUILTIN_STRESS_SCENARIOS.find((item) => item.scenarioId === scenario.scenarioId)
  const display = preset && preset.name === scenario.name && preset.description === scenario.description
    ? getStressScenarioById(scenario.scenarioId, locale)
    : scenario
  const baseCurrency = summary.baseCurrency
  const byClassMap = new Map<
    AssetClass,
    { current: number; shocked: number }
  >()

  const addToClass = (cls: AssetClass, currentMinor: number, shockedMinor: number): void => {
    const prev = byClassMap.get(cls) ?? { current: 0, shocked: 0 }
    prev.current += currentMinor
    prev.shocked += shockedMinor
    byClassMap.set(cls, prev)
  }

  const holdingImpacts: StressHoldingImpact[] = []
  let positionsCurrentTotal = 0
  let positionsShockedTotal = 0

  for (const pos of positions) {
    const mv = pos.marketValueBaseMinor
    if (mv === null || mv <= 0) continue
    const cls = pos.asset.assetClass
    // Liabilities are accounted in `summary.totalLiabilitiesBaseMinor` and must never be
    // summed into positive assets (prevents double-counting when shockedNetWorth = shockedAssets - liabilities).
    if (cls === 'liability') continue
    const market = pos.asset.market
    const rawPriceBps =
      scenario.marketShockBps && scenario.marketShockBps[market] !== undefined
        ? scenario.marketShockBps[market]
        : scenario.assetClassShockBps[cls]
    const priceShockBps = clampShockBps(rawPriceBps)
    const fxShockBps =
      pos.asset.currency === baseCurrency
        ? 0
        : clampShockBps(scenario.fxShockBpsByCurrency?.[pos.asset.currency])

    const shockedMinor = applyCombinedShockMinor(mv, priceShockBps, fxShockBps)
    const deltaMinor = shockedMinor - mv

    positionsCurrentTotal += mv
    positionsShockedTotal += shockedMinor
    addToClass(cls, mv, shockedMinor)

    holdingImpacts.push({
      assetId: pos.assetId,
      symbol: pos.asset.symbol,
      name: pos.asset.name,
      assetClass: cls,
      market,
      currency: pos.asset.currency,
      currentValueBaseMinor: mv,
      shockedValueBaseMinor: shockedMinor,
      deltaBaseMinor: deltaMinor,
      deltaRatio: mv > 0 ? deltaMinor / mv : 0,
      appliedPriceShockBps: priceShockBps,
      appliedFxShockBps: fxShockBps
    })
  }

  // Cash balances: price shock = cash assetClass shock (usually 0), FX shock applies to non-base currencies
  const cashClassShockBps = clampShockBps(scenario.assetClassShockBps.cash)
  let currentAvailCash = 0
  let shockedAvailCash = 0
  let currentTotalCash = 0
  let shockedTotalCash = 0

  if (cashByCurrencyBaseMinor.length > 0) {
    for (const c of cashByCurrencyBaseMinor) {
      const fxShockBps =
        c.currency === baseCurrency
          ? 0
          : clampShockBps(scenario.fxShockBpsByCurrency?.[c.currency])
      const availShocked = applyCombinedShockMinor(
        c.availableBaseMinor,
        cashClassShockBps,
        fxShockBps
      )
      const rowTotalBase =
        c.totalBaseMinor !== undefined ? c.totalBaseMinor : c.availableBaseMinor + c.frozenBaseMinor
      const totalShocked = applyCombinedShockMinor(rowTotalBase, cashClassShockBps, fxShockBps)
      currentAvailCash += c.availableBaseMinor
      shockedAvailCash += availShocked
      currentTotalCash += rowTotalBase
      shockedTotalCash += totalShocked
    }
  } else {
    currentAvailCash = summary.cashAvailableBaseMinor
    shockedAvailCash = applyCombinedShockMinor(summary.cashAvailableBaseMinor, cashClassShockBps, 0)
    currentTotalCash = summary.cashTotalBaseMinor
    shockedTotalCash = applyCombinedShockMinor(summary.cashTotalBaseMinor, cashClassShockBps, 0)
  }

  if (currentTotalCash > 0 || shockedTotalCash > 0) {
    addToClass('cash', currentTotalCash, shockedTotalCash)
  }

  // Preserve any residual non-position/non-cash assets (e.g. pending fund subscriptions) at 0 shock
  const accountedCurrent = positionsCurrentTotal + currentTotalCash
  const residualUnshocked = Math.max(0, summary.totalAssetsBaseMinor - accountedCurrent)
  const shockedTotalAssets = positionsShockedTotal + shockedTotalCash + residualUnshocked

  // Liabilities remain invariant in asset stress scenarios
  const currentLiabilities = summary.totalLiabilitiesBaseMinor
  const currentNetWorth = summary.netWorthBaseMinor
  const shockedNetWorth = shockedTotalAssets - currentLiabilities
  const netWorthDelta = shockedNetWorth - currentNetWorth
  const netWorthDeltaRatio = currentNetWorth !== 0 ? netWorthDelta / Math.abs(currentNetWorth) : 0

  const cashBufferAfterShock = shockedAvailCash - Math.max(0, mandatoryReservedBaseMinor)

  const byAssetClass: StressAssetClassImpact[] = [...byClassMap.entries()]
    .map(([assetClass, vals]) => {
      const delta = vals.shocked - vals.current
      return {
        assetClass,
        currentValueBaseMinor: vals.current,
        shockedValueBaseMinor: vals.shocked,
        deltaBaseMinor: delta,
        deltaRatio: vals.current > 0 ? delta / vals.current : 0
      }
    })
    .sort((a, b) => Math.abs(b.deltaBaseMinor) - Math.abs(a.deltaBaseMinor))

  holdingImpacts.sort((a, b) => a.deltaBaseMinor - b.deltaBaseMinor)

  return {
    scenarioId: scenario.scenarioId,
    scenarioName: display.name,
    scenarioDescription: display.description,
    currentTotalAssetsBaseMinor: summary.totalAssetsBaseMinor,
    shockedTotalAssetsBaseMinor: shockedTotalAssets,
    currentLiabilitiesBaseMinor: currentLiabilities,
    currentNetWorthBaseMinor: currentNetWorth,
    shockedNetWorthBaseMinor: shockedNetWorth,
    netWorthDeltaBaseMinor: netWorthDelta,
    netWorthDeltaRatio,
    currentAvailableCashBaseMinor: currentAvailCash,
    shockedAvailableCashBaseMinor: shockedAvailCash,
    mandatoryReservedBaseMinor: Math.max(0, mandatoryReservedBaseMinor),
    cashBufferAfterShockBaseMinor: cashBufferAfterShock,
    triggersCashShortfall: cashBufferAfterShock < 0,
    byAssetClass,
    topImpactedHoldings: holdingImpacts.slice(0, 8)
  }
}

function pearsonCorrelation(xs: readonly number[], ys: readonly number[]): number | null {
  const n = Math.min(xs.length, ys.length)
  if (n < 2) return null
  let sumX = 0
  let sumY = 0
  for (let i = 0; i < n; i += 1) {
    sumX += xs[i]
    sumY += ys[i]
  }
  const meanX = sumX / n
  const meanY = sumY / n
  let cov = 0
  let varX = 0
  let varY = 0
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - meanX
    const dy = ys[i] - meanY
    cov += dx * dy
    varX += dx * dx
    varY += dy * dy
  }
  const denom = Math.sqrt(varX * varY)
  if (!Number.isFinite(denom) || denom <= 1e-12) return null
  return Math.max(-1, Math.min(1, cov / denom))
}

export interface ComputeCorrelationMatrixInput {
  asOfDate: string
  positions: readonly ComputedPosition[]
  observationsByInstrumentId: ReadonlyMap<string, readonly PriceObservationRecord[]>
  minOverlapRequired?: number
  maxAssets?: number
}

/**
 * Computes forward-only pairwise Pearson return correlation matrix strictly from real
 * accumulated `price_observations`. NEVER fabricates backfilled prices.
 * Pairs with fewer than `minOverlapRequired` (default 5) overlapping daily return intervals
 * are marked `insufficient_data` with `correlation: null`.
 */
export function computeAssetCorrelationMatrix(
  input: ComputeCorrelationMatrixInput,
  locale: AppLocale = getAppLocale()
): AssetCorrelationMatrixResult {
  const minOverlapRequired = Math.max(3, input.minOverlapRequired ?? MIN_CORRELATION_OVERLAP_RETURNS)
  const maxAssets = Math.max(2, Math.min(16, input.maxAssets ?? 12))

  // Sort active priced positions by market value descending (exclude cash/liability without return series)
  const activePositions = [...input.positions]
    .filter(
      (p) =>
        (p.marketValueBaseMinor ?? 0) > 0 &&
        p.asset.assetClass !== 'cash' &&
        p.asset.assetClass !== 'liability'
    )
    .sort((a, b) => (b.marketValueBaseMinor ?? 0) - (a.marketValueBaseMinor ?? 0))
    .slice(0, maxAssets)

  // Map each asset to date -> priceScaled (strictly <= asOfDate, deduped by date taking latest observation per day)
  const priceMapByAssetId = new Map<string, Map<string, number>>()
  const descriptors: CorrelationAssetDescriptor[] = []

  for (const pos of activePositions) {
    const instId = pos.asset.instrumentId ?? null
    const rawObs = instId ? (input.observationsByInstrumentId.get(instId) ?? []) : []
    const datePrice = new Map<string, number>()
    const sortedObs = [...rawObs]
      .filter(
        (obs) =>
          obs.tradeDate <= input.asOfDate &&
          (!obs.firstAvailableAt || toMarketCalendarDate(obs.firstAvailableAt) <= input.asOfDate) &&
          obs.priceScaled > 0
      )
      .sort(
        (a, b) =>
          a.tradeDate.localeCompare(b.tradeDate) || a.observedAt.localeCompare(b.observedAt)
      )
    for (const obs of sortedObs) {
      datePrice.set(obs.tradeDate, obs.priceScaled)
    }
    priceMapByAssetId.set(pos.assetId, datePrice)
    descriptors.push({
      assetId: pos.assetId,
      instrumentId: instId,
      symbol: pos.asset.symbol,
      name: pos.asset.name,
      assetClass: pos.asset.assetClass,
      observationCount: datePrice.size
    })
  }

  const matrix: CorrelationCell[] = []
  const highCorrelationPairs: CorrelationPairAlert[] = []
  const offDiagonalValues: number[] = []

  for (let i = 0; i < descriptors.length; i += 1) {
    for (let j = 0; j < descriptors.length; j += 1) {
      const a = descriptors[i]
      const b = descriptors[j]
      if (i === j) {
        matrix.push({
          assetAId: a.assetId,
          assetBId: b.assetId,
          correlation: a.observationCount >= minOverlapRequired + 1 ? 1 : null,
          overlapReturns: Math.max(0, a.observationCount - 1),
          status: a.observationCount >= minOverlapRequired + 1 ? 'ok' : 'insufficient_data'
        })
        continue
      }

      const mapA = priceMapByAssetId.get(a.assetId)!
      const mapB = priceMapByAssetId.get(b.assetId)!
      const commonDates: string[] = []
      for (const date of mapA.keys()) {
        if (mapB.has(date)) commonDates.push(date)
      }
      commonDates.sort()

      const retA: number[] = []
      const retB: number[] = []
      for (let k = 1; k < commonDates.length; k += 1) {
        const prevDate = commonDates[k - 1]
        const curDate = commonDates[k]
        const pA0 = mapA.get(prevDate)!
        const pA1 = mapA.get(curDate)!
        const pB0 = mapB.get(prevDate)!
        const pB1 = mapB.get(curDate)!
        if (pA0 > 0 && pB0 > 0) {
          retA.push((pA1 - pA0) / pA0)
          retB.push((pB1 - pB0) / pB0)
        }
      }

      if (retA.length < minOverlapRequired) {
        matrix.push({
          assetAId: a.assetId,
          assetBId: b.assetId,
          correlation: null,
          overlapReturns: retA.length,
          status: 'insufficient_data'
        })
        continue
      }

      const r = pearsonCorrelation(retA, retB)
      const roundedR = r === null ? null : Number(r.toFixed(3))
      matrix.push({
        assetAId: a.assetId,
        assetBId: b.assetId,
        correlation: roundedR,
        overlapReturns: retA.length,
        status: roundedR === null ? 'insufficient_data' : 'ok'
      })

      if (i < j && roundedR !== null) {
        offDiagonalValues.push(roundedR)
        if (roundedR >= HIGH_CORRELATION_ALERT_THRESHOLD) {
          highCorrelationPairs.push({
            assetAId: a.assetId,
            symbolA: a.symbol,
            nameA: a.name,
            assetBId: b.assetId,
            symbolB: b.symbol,
            nameB: b.name,
            correlation: roundedR,
            overlapReturns: retA.length
          })
        }
      }
    }
  }

  highCorrelationPairs.sort((a, b) => b.correlation - a.correlation)

  const avgPairwiseCorrelation =
    offDiagonalValues.length > 0
      ? Number(
          (
            offDiagonalValues.reduce((acc, v) => acc + v, 0) / offDiagonalValues.length
          ).toFixed(3)
        )
      : null

  let diversificationNote: string
  if (avgPairwiseCorrelation === null) {
    diversificationNote = tShared(locale, 'planning:overlapMissing', { minOverlapRequired })
  } else if (avgPairwiseCorrelation >= 0.65) {
    diversificationNote = tShared(locale, 'planning:overlapHigh', { correlation: avgPairwiseCorrelation.toFixed(2) })
  } else if (avgPairwiseCorrelation >= 0.35) {
    diversificationNote = tShared(locale, 'planning:overlapMedium', { correlation: avgPairwiseCorrelation.toFixed(2) })
  } else {
    diversificationNote = tShared(locale, 'planning:overlapLow', { correlation: avgPairwiseCorrelation.toFixed(2) })
  }

  return {
    asOfDate: input.asOfDate,
    minOverlapRequired,
    assets: descriptors,
    matrix,
    highCorrelationPairs,
    avgPairwiseCorrelation,
    diversificationNote
  }
}
