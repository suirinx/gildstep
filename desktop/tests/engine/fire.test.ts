import { describe, expect, it } from 'vitest'
import { FIRE_PRESETS, runFireSimulation } from '../../src/shared/engine/fire'

describe('v0.6.0 FIRE & Monte Carlo Compounding Engine', () => {
  it('computes exact deterministic FIRE target, real compounding, and reproducible seeded Monte Carlo quantiles', () => {
    const input = {
      initialWealthMinor: 100_000_000, // ¥1,000,000.00
      monthlyContributionMinor: 1_500_000, // ¥15,000.00/mo
      targetAnnualExpenseMinor: 18_000_000, // ¥180,000.00/yr
      safeWithdrawalRateBps: 360, // 3.6% -> target = ¥5,000,000.00 = 500_000_000 minor
      expectedAnnualReturnBps: 750, // 7.5% nominal
      annualVolatilityBps: 1200, // 12% vol
      annualInflationBps: 250, // 2.5% inflation
      horizonYears: 20,
      simulationPaths: 1000,
      seed: 20260601
    }

    const resA = runFireSimulation(input)
    const resB = runFireSimulation(input)

    // Exact reproducibility with same seed
    expect(resA).toEqual(resB)
    expect(resA.fireTargetRealMinor).toBe(500_000_000)
    expect(resA.currentProgressRatio).toBeCloseTo(0.2, 6)
    expect(resA.series).toHaveLength(21) // year 0..20
    expect(resA.series[0].deterministicRealMinor).toBe(100_000_000)
    expect(resA.totalPrincipalMinor).toBe(100_000_000 + 1_500_000 * 12 * 20)
    expect(resA.deterministicCompoundGainRealMinor).toBeGreaterThan(0)
    expect(resA.finalDeterministicNominalMinor).toBeGreaterThan(resA.finalDeterministicRealMinor)

    // Monotonic quantile ordering at every single year
    for (const pt of resA.series) {
      expect(pt.p10RealMinor).toBeLessThanOrEqual(pt.p25RealMinor)
      expect(pt.p25RealMinor).toBeLessThanOrEqual(pt.p50RealMinor)
      expect(pt.p50RealMinor).toBeLessThanOrEqual(pt.p75RealMinor)
      expect(pt.p75RealMinor).toBeLessThanOrEqual(pt.p90RealMinor)
    }

    expect(resA.successRateRatio).toBeGreaterThan(0.5)
    expect(resA.successRateRatio).toBeLessThanOrEqual(1)
    expect(resA.deterministicYearsToFire).not.toBeNull()
    expect(resA.deterministicYearsToFire!).toBeGreaterThan(8)
    expect(resA.deterministicYearsToFire!).toBeLessThan(20)
  })

  it('handles zero-volatility edge case (all quantiles collapse exactly to deterministic real curve) and already-achieved FIRE', () => {
    const res = runFireSimulation({
      initialWealthMinor: 600_000_000,
      monthlyContributionMinor: 0,
      targetAnnualExpenseMinor: 18_000_000,
      safeWithdrawalRateBps: 400, // target = 450_000_000
      expectedAnnualReturnBps: 500,
      annualVolatilityBps: 0,
      annualInflationBps: 200,
      horizonYears: 10,
      simulationPaths: 200
    })

    expect(res.fireTargetRealMinor).toBe(450_000_000)
    expect(res.deterministicYearsToFire).toBe(0)
    expect(res.medianYearsToFire).toBe(0)
    expect(res.successRateRatio).toBe(1)
    expect(res.finalP10RealMinor).toBe(res.finalDeterministicRealMinor)
    expect(res.finalP90RealMinor).toBe(res.finalDeterministicRealMinor)
    expect(FIRE_PRESETS.length).toBe(3)
  })
})
