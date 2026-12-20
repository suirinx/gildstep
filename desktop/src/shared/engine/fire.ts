import { getAppLocale, tShared } from '../i18n/core'
import type {
  FirePresetId,
  FireSimulationInput,
  FireSimulationResult,
  FireYearPoint
} from '../types/domain'

export const DEFAULT_FIRE_SEED = 20260601

export interface FirePresetDefinition {
  id: Exclude<FirePresetId, 'custom'>
  label: string
  description: string
  expectedAnnualReturnBps: number
  annualVolatilityBps: number
  annualInflationBps: number
  safeWithdrawalRateBps: number
}

export const FIRE_PRESETS: readonly FirePresetDefinition[] = [
  {
    id: 'conservative',
    get label() { return tShared(getAppLocale(), 'ledger:fireConservative') },
    get description() { return tShared(getAppLocale(), 'ledger:fireConservativeNote') },
    expectedAnnualReturnBps: 450,
    annualVolatilityBps: 600,
    annualInflationBps: 250,
    safeWithdrawalRateBps: 300
  },
  {
    id: 'balanced',
    get label() { return tShared(getAppLocale(), 'ledger:fireBalanced') },
    get description() { return tShared(getAppLocale(), 'ledger:fireBalancedNote') },
    expectedAnnualReturnBps: 700,
    annualVolatilityBps: 1200,
    annualInflationBps: 250,
    safeWithdrawalRateBps: 350
  },
  {
    id: 'growth',
    get label() { return tShared(getAppLocale(), 'ledger:fireGrowth') },
    get description() { return tShared(getAppLocale(), 'ledger:fireGrowthNote') },
    expectedAnnualReturnBps: 950,
    annualVolatilityBps: 1800,
    annualInflationBps: 250,
    safeWithdrawalRateBps: 400
  }
]

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

/**
 * Mulberry32 deterministic 32-bit PRNG for reproducible local Monte Carlo simulations.
 */
function createMulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Box-Muller standard normal sample N(0, 1).
 */
function sampleStandardNormal(rng: () => number): number {
  const u1 = Math.max(1e-12, rng())
  const u2 = rng()
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
}

function quantileSorted(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0
  if (sorted.length === 1) return sorted[0]
  const pos = clamp(q, 0, 1) * (sorted.length - 1)
  const lower = Math.floor(pos)
  const upper = Math.ceil(pos)
  if (lower === upper) return sorted[lower]
  const weight = pos - lower
  return sorted[lower] + (sorted[upper] - sorted[lower]) * weight
}

function toSafeMinor(value: number): number {
  if (!Number.isFinite(value)) return 0
  const capped = Math.min(Number.MAX_SAFE_INTEGER, Math.max(-Number.MAX_SAFE_INTEGER, value))
  return Math.round(capped)
}

/**
 * Runs deterministic FIRE compounding + seeded lognormal monthly Monte Carlo simulation.
 *
 * - All monetary inputs & outputs are integer minor units in the caller's base currency.
 * - Real wealth trajectories deflate nominal balances by `(1 + inflation)^t` so every year's
 *   purchasing power is directly comparable to today's `fireTargetRealMinor`.
 * - Monthly contributions grow with inflation (constant real purchasing-power DCA), matching
 *   long-horizon financial planning standards.
 */
export function runFireSimulation(input: FireSimulationInput): FireSimulationResult {
  const initialWealth = Math.max(0, Number.isFinite(input.initialWealthMinor) ? input.initialWealthMinor : 0)
  const monthlyContribReal = Math.max(
    0,
    Number.isFinite(input.monthlyContributionMinor) ? input.monthlyContributionMinor : 0
  )
  const annualExpenseReal = Math.max(
    0,
    Number.isFinite(input.targetAnnualExpenseMinor) ? input.targetAnnualExpenseMinor : 0
  )

  const swrBps = clamp(Math.round(input.safeWithdrawalRateBps), 100, 1000)
  const returnBps = clamp(Math.round(input.expectedAnnualReturnBps), -500, 2500)
  const volBps = clamp(Math.round(input.annualVolatilityBps), 0, 6000)
  const inflationBps = clamp(Math.round(input.annualInflationBps), 0, 1500)
  const horizonYears = clamp(Math.round(input.horizonYears), 1, 50)
  const simulationPaths = clamp(Math.round(input.simulationPaths ?? 1000), 100, 2000)
  const seed = Number.isInteger(input.seed) ? (input.seed as number) : DEFAULT_FIRE_SEED

  const swr = swrBps / 10_000
  const fireTargetReal = annualExpenseReal > 0 ? Math.round(annualExpenseReal / swr) : 0
  const currentProgressRatio =
    fireTargetReal > 0 ? initialWealth / fireTargetReal : initialWealth > 0 ? 1 : 0

  const annualNominalReturn = returnBps / 10_000
  const annualVol = volBps / 10_000
  const annualInflation = inflationBps / 10_000

  const monthlyNominalGrowth = Math.pow(1 + annualNominalReturn, 1 / 12)
  const monthlyInflationFactor = Math.pow(1 + annualInflation, 1 / 12)
  const monthlyRealFactor = monthlyNominalGrowth / monthlyInflationFactor

  // Geometric Brownian motion parameters in REAL return space so monthly real compounding
  // has expected growth factor `monthlyRealFactor` and annualized log-volatility `annualVol`.
  const dt = 1 / 12
  const muRealLog = Math.log(monthlyRealFactor) / dt
  const driftPerStep = (muRealLog - 0.5 * annualVol * annualVol) * dt
  const volPerStep = annualVol * Math.sqrt(dt)

  // Deterministic series (year 0..horizonYears)
  const detNominalByYear: number[] = new Array(horizonYears + 1).fill(0)
  const detRealByYear: number[] = new Array(horizonYears + 1).fill(0)
  const principalByYear: number[] = new Array(horizonYears + 1).fill(0)

  let detNominal = initialWealth
  let detReal = initialWealth
  let principalReal = initialWealth
  let deterministicYearsToFire: number | null =
    fireTargetReal > 0 && initialWealth >= fireTargetReal ? 0 : null

  detNominalByYear[0] = detNominal
  detRealByYear[0] = detReal
  principalByYear[0] = principalReal

  for (let year = 1; year <= horizonYears; year += 1) {
    for (let m = 0; m < 12; m += 1) {
      const monthIndex = (year - 1) * 12 + m
      const inflScale = Math.pow(monthlyInflationFactor, monthIndex)
      detNominal = detNominal * monthlyNominalGrowth + monthlyContribReal * inflScale
      detReal = detReal * monthlyRealFactor + monthlyContribReal
      principalReal += monthlyContribReal
      if (deterministicYearsToFire === null && fireTargetReal > 0 && detReal >= fireTargetReal) {
        deterministicYearsToFire = Number(((monthIndex + 1) / 12).toFixed(1))
      }
    }
    detNominalByYear[year] = detNominal
    detRealByYear[year] = detReal
    principalByYear[year] = principalReal
  }

  // Monte Carlo simulation (real purchasing power space)
  const rng = createMulberry32(seed)
  const realBalancesByYear: number[][] = Array.from(
    { length: horizonYears + 1 },
    () => new Array<number>(simulationPaths)
  )
  const pathYearsToFire: number[] = []
  let successCount = 0

  for (let p = 0; p < simulationPaths; p += 1) {
    let wealthReal = initialWealth
    let reachedYear: number | null =
      fireTargetReal > 0 && wealthReal >= fireTargetReal ? 0 : null
    realBalancesByYear[0][p] = wealthReal

    for (let year = 1; year <= horizonYears; year += 1) {
      for (let m = 0; m < 12; m += 1) {
        if (volPerStep === 0) {
          wealthReal = wealthReal * monthlyRealFactor + monthlyContribReal
        } else {
          const z = sampleStandardNormal(rng)
          const stepFactor = Math.exp(driftPerStep + volPerStep * z)
          wealthReal = Math.max(0, wealthReal * stepFactor + monthlyContribReal)
        }
        if (reachedYear === null && fireTargetReal > 0 && wealthReal >= fireTargetReal) {
          reachedYear = Number((((year - 1) * 12 + m + 1) / 12).toFixed(1))
        }
      }
      realBalancesByYear[year][p] = wealthReal
    }

    if (reachedYear !== null) {
      pathYearsToFire.push(reachedYear)
    }
    if (fireTargetReal === 0 || wealthReal >= fireTargetReal) {
      successCount += 1
    }
  }

  const series: FireYearPoint[] = []
  for (let year = 0; year <= horizonYears; year += 1) {
    const col = realBalancesByYear[year]
    col.sort((a, b) => a - b)
    series.push({
      year,
      principalMinor: toSafeMinor(principalByYear[year]),
      deterministicNominalMinor: toSafeMinor(detNominalByYear[year]),
      deterministicRealMinor: toSafeMinor(detRealByYear[year]),
      p10RealMinor: toSafeMinor(quantileSorted(col, 0.1)),
      p25RealMinor: toSafeMinor(quantileSorted(col, 0.25)),
      p50RealMinor: toSafeMinor(quantileSorted(col, 0.5)),
      p75RealMinor: toSafeMinor(quantileSorted(col, 0.75)),
      p90RealMinor: toSafeMinor(quantileSorted(col, 0.9)),
      fireTargetRealMinor: fireTargetReal
    })
  }

  pathYearsToFire.sort((a, b) => a - b)
  const medianYearsToFire =
    fireTargetReal === 0
      ? 0
      : pathYearsToFire.length >= Math.ceil(simulationPaths / 2)
        ? pathYearsToFire[Math.floor(simulationPaths / 2)]
        : null

  const last = series[series.length - 1]
  return {
    fireTargetRealMinor: fireTargetReal,
    currentProgressRatio,
    deterministicYearsToFire,
    medianYearsToFire,
    successRateRatio: successCount / simulationPaths,
    finalDeterministicRealMinor: last.deterministicRealMinor,
    finalDeterministicNominalMinor: last.deterministicNominalMinor,
    finalP10RealMinor: last.p10RealMinor,
    finalP50RealMinor: last.p50RealMinor,
    finalP90RealMinor: last.p90RealMinor,
    totalPrincipalMinor: last.principalMinor,
    deterministicCompoundGainRealMinor: last.deterministicRealMinor - last.principalMinor,
    series,
    simulationPaths,
    seed
  }
}
