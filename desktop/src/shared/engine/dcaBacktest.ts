// Pure deterministic Fixed-Scale DCA Historical Backtest Simulator for Gildstep v1.0.0.
// Supports initial lump sum + weekly / biweekly / monthly installments across 1/2/3/5/10Y windows,
// optional cross-currency FX conversion, exact BigInt share accumulation, XIRR annualized return,
// and maximum drawdown calculation.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type { CurrencyCode } from '../types/domain'
import {
  BPS_SCALE_BIGINT,
  FX_SCALE,
  PRICE_SCALE,
  PRICE_SCALE_BIGINT,
  QTY_SCALE_BIGINT,
  convertMinorCurrency,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber
} from './money'
import { addDaysIso } from './obligations'
import { computeXirr, type XirrCashflow } from './returns'

export type DcaBacktestFrequency = 'weekly' | 'biweekly' | 'monthly'
export type DcaBacktestWindowYears = 1 | 2 | 3 | 5 | 10
export type DcaBenchmarkPresetId = 'nasdaq100' | 'sp500' | 'csi300' | 'hstech' | 'gold'

export interface DcaHistoricalPricePoint {
  /** ISO date YYYY-MM-DD */
  date: string
  /** Price per unit scaled by PRICE_SCALE (1e6). */
  priceScaled: number
  /** Optional FX rate (baseCurrency per 1 asset currency) scaled by FX_SCALE (1e6). Defaults to FX_SCALE. */
  fxToBaseMicros?: number
}

export interface DcaBacktestInput {
  /** Initial lump-sum investment in asset currency minor units (>= 0). */
  initialLumpSumMinor: number
  /** Recurring installment amount in asset currency minor units (>= 0). */
  periodicAmountMinor: number
  frequency: DcaBacktestFrequency
  windowYears: DcaBacktestWindowYears
  currency: CurrencyCode
  baseCurrency: CurrencyCode
  /** Historical chronological price points; when omitted, uses deterministic representative sample series. */
  priceSeries?: readonly DcaHistoricalPricePoint[]
  /** Representative sample preset when priceSeries is omitted. */
  presetId?: DcaBenchmarkPresetId
  /** Optional anchor end date YYYY-MM-DD when generating sample series. */
  asOfDate?: string
}

export interface DcaCurvePoint {
  date: string
  investedBaseMinor: number
  valueBaseMinor: number
  sharesScaled: number
  /** Drawdown from running peak valuation in basis points (0 or negative). */
  drawdownBps: number
}

export interface DcaBacktestResult {
  currency: CurrencyCode
  baseCurrency: CurrencyCode
  frequency: DcaBacktestFrequency
  windowYears: DcaBacktestWindowYears
  startDate: string
  endDate: string
  installmentCount: number
  totalInvestedBaseMinor: number
  endingValueBaseMinor: number
  totalProfitBaseMinor: number
  simpleReturnBps: number
  /** Percentage value (e.g. 24.5 means +24.50%). */
  simpleReturnPct: number
  xirrAnnualizedBps: number | null
  xirrAnnualizedPct: number | null
  /** Maximum drawdown magnitude in positive basis points (e.g. 1850 = 18.50% peak-to-trough drop). */
  maxDrawdownBps: number
  maxDrawdownPct: number
  isHistoricalSample: boolean
  curve: DcaCurvePoint[]
}

const PRESET_PARAMS: Readonly<
  Record<
    DcaBenchmarkPresetId,
    { basePrice: number; driftAnnual: number; waveAmp: number; cycleMonths: number; fxMicros: number }
  >
> = {
  nasdaq100: { basePrice: 120, driftAnnual: 0.145, waveAmp: 0.18, cycleMonths: 28, fxMicros: 7_200_000 },
  sp500: { basePrice: 400, driftAnnual: 0.105, waveAmp: 0.12, cycleMonths: 32, fxMicros: 7_200_000 },
  csi300: { basePrice: 38, driftAnnual: 0.045, waveAmp: 0.21, cycleMonths: 26, fxMicros: FX_SCALE },
  hstech: { basePrice: 45, driftAnnual: 0.065, waveAmp: 0.27, cycleMonths: 22, fxMicros: 920_000 },
  gold: { basePrice: 195, driftAnnual: 0.085, waveAmp: 0.09, cycleMonths: 36, fxMicros: 7_200_000 }
}

/**
 * Generates a deterministic weekly representative benchmark series when live historical bars
 * have not yet been fetched. Always clearly marked `isHistoricalSample: true` in results.
 */
export function buildRepresentativeDcaSeries(
  presetId: DcaBenchmarkPresetId,
  years: DcaBacktestWindowYears,
  endDate = '2026-03-15',
  useIdentityFx = true
): DcaHistoricalPricePoint[] {
  const cfg = PRESET_PARAMS[presetId] ?? PRESET_PARAMS.sp500
  const totalWeeks = years * 52
  const startIso = addDaysIso(endDate, -totalWeeks * 7)
  const points: DcaHistoricalPricePoint[] = []

  for (let w = 0; w <= totalWeeks; w += 1) {
    const date = addDaysIso(startIso, w * 7)
    const tYears = w / 52
    const trend = Math.pow(1 + cfg.driftAnnual, tYears)
    const phase1 = (2 * Math.PI * (w / 4.33)) / cfg.cycleMonths
    const phase2 = (2 * Math.PI * (w / 4.33)) / (cfg.cycleMonths * 0.43)
    const cycle = 1 + cfg.waveAmp * Math.sin(phase1) + cfg.waveAmp * 0.35 * Math.cos(phase2)
    const rawPrice = Math.max(cfg.basePrice * 0.35, cfg.basePrice * trend * cycle)
    const priceScaled = Math.max(1, Math.round(rawPrice * PRICE_SCALE))
    points.push({
      date,
      priceScaled,
      fxToBaseMicros: useIdentityFx ? FX_SCALE : cfg.fxMicros
    })
  }
  return points
}

function advanceInstallmentDate(isoDate: string, frequency: DcaBacktestFrequency): string {
  if (frequency === 'weekly') return addDaysIso(isoDate, 7)
  if (frequency === 'biweekly') return addDaysIso(isoDate, 14)
  // Monthly: advance calendar month cleanly, clamping day to last day of target month
  const [yStr, mStr, dStr] = isoDate.split('-')
  const year = Number.parseInt(yStr, 10)
  const month = Number.parseInt(mStr, 10)
  const day = Number.parseInt(dStr, 10)
  const nextMonthZero = month // current is 1-based, so month === next 0-based month
  const nextYear = year + Math.floor(nextMonthZero / 12)
  const targetMonth1Based = (nextMonthZero % 12) + 1
  const maxDayInMonth = new Date(Date.UTC(nextYear, targetMonth1Based, 0)).getUTCDate()
  const clampedDay = Math.min(day, maxDayInMonth)
  return `${String(nextYear).padStart(4, '0')}-${String(targetMonth1Based).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`
}

function computeShareDeltaScaled(
  amountMinor: number,
  priceScaled: number,
  currency: CurrencyCode
): bigint {
  if (amountMinor <= 0 || priceScaled <= 0) return 0n
  const minorFactor = BigInt(currencyMinorFactor(currency))
  return mulDivHalfEven(
    BigInt(amountMinor) * QTY_SCALE_BIGINT,
    PRICE_SCALE_BIGINT,
    BigInt(priceScaled) * minorFactor
  )
}

function computePositionValueNativeMinor(
  sharesScaled: bigint,
  priceScaled: number,
  currency: CurrencyCode
): number {
  if (sharesScaled <= 0n || priceScaled <= 0) return 0
  const minorFactor = BigInt(currencyMinorFactor(currency))
  const valBig = mulDivHalfEven(
    sharesScaled * BigInt(priceScaled),
    minorFactor,
    QTY_SCALE_BIGINT * PRICE_SCALE_BIGINT
  )
  return toSafeNumber(valBig, 'dca.positionValueNativeMinor')
}

/**
 * Runs a pure fixed-scale Dollar-Cost Averaging (DCA) historical backtest.
 * Computes exact shares acquired per installment, cross-currency FX conversion into `baseCurrency`,
 * cumulative invested capital, ending portfolio value, simple return %, XIRR annualized %,
 * and peak-to-trough max drawdown % (measured on TWR wealth index so new contributions never hide drawdowns).
 */
export function runDcaBacktest(input: DcaBacktestInput): DcaBacktestResult {
  const initialLumpSumMinor = Math.max(0, Math.trunc(input.initialLumpSumMinor))
  const periodicAmountMinor = Math.max(0, Math.trunc(input.periodicAmountMinor))
  const isHistoricalSample = !input.priceSeries || input.priceSeries.length === 0

  const rawSeries = isHistoricalSample
    ? buildRepresentativeDcaSeries(
        input.presetId ?? 'sp500',
        input.windowYears,
        input.asOfDate ?? '2026-03-15',
        input.currency === input.baseCurrency
      )
    : [...input.priceSeries!]

  // Filter valid positive points and sort chronologically (deduplicating same date)
  const dedup = new Map<string, DcaHistoricalPricePoint>()
  for (const pt of rawSeries) {
    if (!pt || typeof pt.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(pt.date)) continue
    if (!Number.isSafeInteger(pt.priceScaled) || pt.priceScaled <= 0) continue
    dedup.set(pt.date, {
      date: pt.date,
      priceScaled: pt.priceScaled,
      fxToBaseMicros:
        pt.fxToBaseMicros && Number.isSafeInteger(pt.fxToBaseMicros) && pt.fxToBaseMicros > 0
          ? pt.fxToBaseMicros
          : FX_SCALE
    })
  }
  const allSorted = Array.from(dedup.values()).sort((a, b) => a.date.localeCompare(b.date))

  if (allSorted.length === 0) {
    const emptyDate = input.asOfDate ?? '2026-03-15'
    return {
      currency: input.currency,
      baseCurrency: input.baseCurrency,
      frequency: input.frequency,
      windowYears: input.windowYears,
      startDate: emptyDate,
      endDate: emptyDate,
      installmentCount: 0,
      totalInvestedBaseMinor: 0,
      endingValueBaseMinor: 0,
      totalProfitBaseMinor: 0,
      simpleReturnBps: 0,
      simpleReturnPct: 0,
      xirrAnnualizedBps: null,
      xirrAnnualizedPct: null,
      maxDrawdownBps: 0,
      maxDrawdownPct: 0,
      isHistoricalSample,
      curve: []
    }
  }

  // Restrict to requested windowYears ending at latest available point
  const latestDate = allSorted[allSorted.length - 1].date
  const windowCutoff = addDaysIso(latestDate, -Math.round(input.windowYears * 365.25))
  const inWindow = allSorted.filter((pt) => pt.date >= windowCutoff)
  const series = inWindow.length >= 2 ? inWindow : allSorted

  const startDate = series[0].date
  const endDate = series[series.length - 1].date

  let sharesScaled = 0n
  let totalInvestedBaseBig = 0n
  let installmentCount = 0
  let nextInstallmentDate = startDate
  const xirrCashflows: XirrCashflow[] = []
  const curve: DcaCurvePoint[] = []

  // Track pure NAV wealth index (price * FX) to compute true investment drawdown unaffected by inflows
  let peakUnitBaseScaled = 0n
  let maxDrawdownBps = 0

  for (let i = 0; i < series.length; i += 1) {
    const pt = series[i]
    const fxMicros = input.currency === input.baseCurrency ? FX_SCALE : (pt.fxToBaseMicros ?? FX_SCALE)

    let contributedNativeMinor = 0
    if (i === 0 && initialLumpSumMinor > 0) {
      contributedNativeMinor += initialLumpSumMinor
    }
    if (periodicAmountMinor > 0 && pt.date >= nextInstallmentDate) {
      contributedNativeMinor += periodicAmountMinor
      installmentCount += 1
      while (nextInstallmentDate <= pt.date) {
        nextInstallmentDate = advanceInstallmentDate(nextInstallmentDate, input.frequency)
      }
    }

    if (contributedNativeMinor > 0) {
      const addedShares = computeShareDeltaScaled(contributedNativeMinor, pt.priceScaled, input.currency)
      sharesScaled += addedShares
      const contributedBaseMinor =
        input.currency === input.baseCurrency
          ? contributedNativeMinor
          : convertMinorCurrency(contributedNativeMinor, input.currency, input.baseCurrency, fxMicros)
      totalInvestedBaseBig += BigInt(contributedBaseMinor)
      xirrCashflows.push({
        date: pt.date,
        amountMinor: -contributedBaseMinor
      })
    }

    const valNative = computePositionValueNativeMinor(sharesScaled, pt.priceScaled, input.currency)
    const valBase =
      input.currency === input.baseCurrency
        ? valNative
        : convertMinorCurrency(valNative, input.currency, input.baseCurrency, fxMicros)

    const unitBaseScaled = BigInt(pt.priceScaled) * BigInt(fxMicros)
    if (unitBaseScaled > peakUnitBaseScaled) {
      peakUnitBaseScaled = unitBaseScaled
    }
    let drawdownBps = 0
    if (peakUnitBaseScaled > 0n && unitBaseScaled < peakUnitBaseScaled) {
      const dropBpsBig = mulDivHalfEven(
        peakUnitBaseScaled - unitBaseScaled,
        BPS_SCALE_BIGINT,
        peakUnitBaseScaled
      )
      const dropBps = toSafeNumber(dropBpsBig, 'dca.drawdownBps')
      drawdownBps = -dropBps
      if (dropBps > maxDrawdownBps) {
        maxDrawdownBps = dropBps
      }
    }

    curve.push({
      date: pt.date,
      investedBaseMinor: toSafeNumber(totalInvestedBaseBig, 'dca.curveInvested'),
      valueBaseMinor: valBase,
      sharesScaled: toSafeNumber(sharesScaled, 'dca.curveShares'),
      drawdownBps
    })
  }

  const totalInvestedBaseMinor = toSafeNumber(totalInvestedBaseBig, 'dca.totalInvestedBaseMinor')
  const endingValueBaseMinor = curve[curve.length - 1]?.valueBaseMinor ?? 0
  const totalProfitBaseMinor = toSafeNumber(
    BigInt(endingValueBaseMinor) - totalInvestedBaseBig,
    'dca.totalProfitBaseMinor'
  )

  const simpleReturnBps =
    totalInvestedBaseBig > 0n
      ? toSafeNumber(
          mulDivHalfEven(
            BigInt(endingValueBaseMinor) - totalInvestedBaseBig,
            BPS_SCALE_BIGINT,
            totalInvestedBaseBig
          ),
          'dca.simpleReturnBps'
        )
      : 0

  const xirrResult =
    xirrCashflows.length > 0 && endingValueBaseMinor >= 0
      ? computeXirr(xirrCashflows, endDate, endingValueBaseMinor)
      : { rate: null, status: 'insufficient_cashflows' as const }

  const xirrAnnualizedBps =
    xirrResult.rate !== null && Number.isFinite(xirrResult.rate)
      ? Math.round(xirrResult.rate * 10_000)
      : null

  return {
    currency: input.currency,
    baseCurrency: input.baseCurrency,
    frequency: input.frequency,
    windowYears: input.windowYears,
    startDate,
    endDate,
    installmentCount,
    totalInvestedBaseMinor,
    endingValueBaseMinor,
    totalProfitBaseMinor,
    simpleReturnBps,
    simpleReturnPct: Math.round(simpleReturnBps) / 100,
    xirrAnnualizedBps,
    xirrAnnualizedPct: xirrAnnualizedBps !== null ? Math.round(xirrAnnualizedBps) / 100 : null,
    maxDrawdownBps,
    maxDrawdownPct: Math.round(maxDrawdownBps) / 100,
    isHistoricalSample,
    curve
  }
}
